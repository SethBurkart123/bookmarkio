// Bonjour for a listening sync server, through the OS's own responder: no library, and nothing where it has no tool.

// A small parent for the responder's tool: its stdin closes when this server stops or dies, however it dies, so no registration outlives it.
const WATCH = "const child = Bun.spawn(process.argv.slice(1), { stdio: ['ignore', 'ignore', 'ignore'] }); await Bun.stdin.text(); child.kill(); await child.exited";

function command(name: string, port: number, txt: string[]) {
  const linux = process.platform === "linux";
  const tool = Bun.which(linux ? "avahi-publish-service" : "dns-sd");
  if (!tool) return;
  return linux ? [tool, "--", name, "_bookmarkio._tcp", String(port), ...txt] : [tool, "-R", name, "_bookmarkio._tcp", "local", String(port), ...txt];
}

/** Returns announce(name): advertises the server under that name, again after a rename; with no name, takes it down. */
export function advertiser(port: number, protocol: number) {
  let child: Bun.Subprocess<"pipe", "ignore", "ignore"> | undefined;
  let current: string | undefined;
  return async (name?: string) => {
    if (name === current) return;
    current = name;
    const old = child;
    // A DNS-SD instance name holds 63 bytes; decoding in stream mode drops a character cut in half.
    const run = name && command(new TextDecoder().decode(Buffer.from(name).subarray(0, 63), { stream: true }), port, [`name=${name}`, `protocol=${protocol}`, "path=/"]);
    child = run ? Bun.spawn([process.execPath, "-e", WATCH, "--", ...run], { stdin: "pipe", stdout: "ignore", stderr: "ignore" }) : undefined;
    old?.stdin.end();
    await old?.exited;
  };
}
