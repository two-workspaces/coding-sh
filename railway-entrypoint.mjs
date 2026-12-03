// Railway entrypoint for coding.sh serve (runs under the image's own node; the image has no shell).
//
// 1. Builds serve's key lists from the template's two generated keys:
//      CODING_SH_INGEST_KEY -> CODING_SH_INGEST_KEYS=team:<key>  (unless CODING_SH_INGEST_KEYS is set)
//      CODING_SH_READ_KEY   -> CODING_SH_READ_KEYS=*:<key>       (unless CODING_SH_READ_KEYS or
//                                                                 CODING_SH_BASIC_AUTH is set)
//    The variables hold the keys themselves, so a deployer copies them straight from Railway.
// 2. Refuses what would lose data or open the server: no Postgres store (SQLite would sit on the
//    container's disk and vanish on every redeploy), CODING_SH_INSECURE, a short or reused key.
// 3. Waits for Postgres on the private network (a fresh deploy starts both at once; serve itself
//    waits only 30 s).
// 4. Runs serve as a child and passes SIGTERM on, so Railway's draining lets it flush its queue.
// Anything wrong in 2, or serve stopping on its own within a minute of starting (a refused
// password, a bad key list), gives a notice page on $PORT instead of a crash loop: /healthz
// answers 200 so the deploy stays up, every other path says what to fix. Values are never
// printed, only variable names.
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";

const env = { ...process.env };
const port = Number(env.PORT || 4318);
const problems = [];
const log = (msg) => console.log(`[railway] ${msg}`);

function key(name, prefix, other) {
  const v = (env[name] || "").trim();
  if (!v) return "";
  if (v.length < 24) problems.push(`${name} is shorter than 24 characters. Use a long random key; the template generates one like ${prefix}…`);
  else if (/[\s,:]/.test(v)) problems.push(`${name} contains a space, comma or colon. Use a single key; for several keys set ${name}S instead.`);
  else if (v.startsWith(other)) problems.push(`${name} starts with ${other}, which is the other kind of key. Give it a ${prefix}… key.`);
  return v;
}

const ingest = key("CODING_SH_INGEST_KEY", "csh_ik_", "csh_rk_");
const read = key("CODING_SH_READ_KEY", "csh_rk_", "csh_ik_");
if (ingest && read && ingest === read) problems.push("CODING_SH_INGEST_KEY and CODING_SH_READ_KEY are the same key. They must differ: anyone who sends sessions could read everyone's.");

if (!(env.CODING_SH_INGEST_KEYS || "").trim()) {
  if (ingest) env.CODING_SH_INGEST_KEYS = `team:${ingest}`;
  else problems.push("CODING_SH_INGEST_KEY is empty. Set it to a long random key (csh_ik_ followed by 43 letters, digits, - or _), or set CODING_SH_INGEST_KEYS.");
}
if (!(env.CODING_SH_READ_KEYS || "").trim() && !(env.CODING_SH_BASIC_AUTH || "").trim()) {
  if (read) env.CODING_SH_READ_KEYS = `*:${read}`;
  else problems.push("CODING_SH_READ_KEY is empty. Set it to a long random key (csh_rk_ followed by 43 letters, digits, - or _), or set CODING_SH_READ_KEYS or CODING_SH_BASIC_AUTH.");
}
if (/^(1|true|yes|on)$/i.test((env.CODING_SH_INSECURE || "").trim())) {
  problems.push("CODING_SH_INSECURE is on, which lets anyone on the internet send and read sessions. Remove it.");
}

const store = (env.CODING_SH_STORE_URL || env.DATABASE_URL || "").trim();
let dbHost = "", dbPort = 5432;
if (!/^postgres(ql)?:\/\//i.test(store)) {
  problems.push("CODING_SH_STORE_URL is not a postgres:// URL. Point it at the Postgres service as the template did: postgres://${{Postgres.POSTGRES_USER}}:${{Postgres.POSTGRES_PASSWORD}}@${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432/${{Postgres.POSTGRES_DB}}. Without it serve would keep sessions on the container's disk and lose them on every redeploy.");
} else {
  try {
    const u = new URL(store);
    dbHost = u.hostname.replace(/^\[|\]$/g, "");
    dbPort = Number(u.port || 5432);
    if (!dbHost) throw new Error("no host");
    env.CODING_SH_STORE_URL = store;
  } catch {
    problems.push("CODING_SH_STORE_URL is not a valid URL (postgres://user:password@host:5432/db).");
  }
}

function notice(lines) {
  for (const l of lines) log(`NOT STARTED: ${l}`);
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const html = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>coding.sh needs a fix</title>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:42rem;margin:3rem auto;padding:0 1rem;color:#111">
<h1 style="font-size:1.4rem">coding.sh is not running yet</h1>
<p>The server did not start because of its settings on Railway. Fix this in the <b>coding.sh</b> service's Variables, and Railway redeploys it:</p>
<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
<p>The deploy logs say the same.</p></body>`;
  http.createServer((req, res) => {
    if ((req.url || "").split("?")[0] === "/healthz") { res.writeHead(200, { "content-type": "text/plain" }); return res.end("notice page: see the deploy logs\n"); }
    res.writeHead(503, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(html);
  }).listen(port, "::", () => log(`serving a notice page on port ${port}`));
  const stop = () => process.exit(0);
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

function reachable(host, p) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port: p });
    const done = (ok) => { s.destroy(); resolve(ok); };
    s.setTimeout(3000, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

async function main() {
  if (problems.length) return notice(problems);

  let stopping = false;
  process.on("SIGTERM", () => { stopping = true; });
  const t0 = Date.now();
  while (!(await reachable(dbHost, dbPort))) {
    if (stopping) process.exit(0);
    const s = Math.round((Date.now() - t0) / 1000);
    if (s >= 600) { log(`Postgres at ${dbHost}:${dbPort} still unreachable after ${s} s; exiting so Railway restarts the service`); process.exit(1); }
    if (s % 15 < 2) log(`waiting for Postgres at ${dbHost}:${dbPort} (${s} s)`);
    await new Promise((r) => setTimeout(r, 2000));
  }

  const domain = env.RAILWAY_PUBLIC_DOMAIN;
  if (domain) log(`viewer: https://${domain}/ (paste CODING_SH_READ_KEY from the service's Variables); clients: coding.sh init --remote https://${domain} --key <CODING_SH_INGEST_KEY>`);

  const started = Date.now();
  const child = spawn(process.execPath, ["/app/cli.mjs", "serve"], { env, stdio: "inherit" });
  for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { stopping = true; child.kill(sig); });
  child.on("exit", (code, signal) => {
    if (stopping || code === 0) process.exit(code ?? 0);
    if (Date.now() - started < 60_000) {
      return notice([
        `coding.sh serve stopped right after starting (exit ${code ?? signal}). The line just above in the deploy logs names the setting it refused: usually CODING_SH_STORE_URL's password or database, or an entry in CODING_SH_INGEST_KEYS / CODING_SH_READ_KEYS.`,
      ]);
    }
    process.exit(code ?? 1);
  });
}

main();
