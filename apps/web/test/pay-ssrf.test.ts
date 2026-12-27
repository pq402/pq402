import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkPublicUrl, isPublicAddress, postPublic, publicAddress, sendPinned, UnsafeRequest, type PinnedRequest } from "../src/lib/ssrf";

const problem = (url: unknown) => { const checked = checkPublicUrl(url); return "problem" in checked ? checked.problem : null; };
const found = (...addresses: string[]) => async () => addresses.map((address) => ({ address }));

describe("checkPublicUrl", () => {
  it.each(["https://example.com/hook", "https://a.b.example.co.uk/x?y=1", "https://example.com:443/", "https://xn--bcher-kva.example.com/", "https://EXAMPLE.com"])("accepts %s", (url) => expect(problem(url)).toBeNull());
  it("returns the normal form", () => expect(checkPublicUrl("https://EXAMPLE.com:443/a/../b")).toEqual({ url: "https://example.com/b", host: "example.com" }));
  it.each([
    ["http://example.com", "url_not_https"], ["ftp://example.com", "url_not_https"], ["javascript:alert(1)", "url_not_https"], ["file:///etc/passwd", "url_not_https"], ["data:text/html,x", "url_not_https"],
    ["https://example.com:8443/", "url_has_port"], ["https://example.com:80/", "url_has_port"], ["https://example.com:22", "url_has_port"],
    ["https://user:pass@example.com/", "url_has_credentials"], ["https://user@example.com/", "url_has_credentials"], ["https://@example.com/", "url_has_credentials"], ["https://example.com@127.0.0.1/", "url_has_credentials"],
    ["https://localhost/", "url_host_not_public"], ["https://localhost./", "url_host_not_public"], ["https://app.localhost/", "url_host_not_public"], ["https://printer.local/", "url_host_not_public"], ["https://metadata.google.internal/", "url_host_not_public"],
    ["https://intranet/", "url_host_not_public"], ["https://example.com./", "url_host_not_public"], ["https://1.0.0.127.in-addr.arpa/", "url_host_not_public"],
    // One address in many spellings, and public ones too.
    ["https://127.0.0.1/", "url_host_not_public"], ["https://2130706433/", "url_host_not_public"], ["https://0x7f000001/", "url_host_not_public"], ["https://0x7f.0.0.1/", "url_host_not_public"], ["https://0177.0.0.1/", "url_host_not_public"],
    ["https://017700000001/", "url_host_not_public"], ["https://127.1/", "url_host_not_public"], ["https://127.0.1/", "url_host_not_public"], ["https://0/", "url_host_not_public"], ["https://１２７.0.0.1/", "url_host_not_public"], ["https://8.8.8.8/", "url_host_not_public"],
    ["https://169.254.169.254/latest/meta-data/", "url_host_not_public"], ["https://2852039166/", "url_host_not_public"], ["https://[::ffff:169.254.169.254]/", "url_host_not_public"], ["https://[fd00:ec2::254]/", "url_host_not_public"], ["https://[fe80::1]/", "url_host_not_public"], ["https://192.168.1.1/", "url_host_not_public"], ["https://10.0.0.1/", "url_host_not_public"], ["https://[::1]/", "url_host_not_public"], ["https://[::ffff:127.0.0.1]/", "url_host_not_public"], ["https://[::ffff:7f00:1]/", "url_host_not_public"], ["https://[2606:4700::1111]/", "url_host_not_public"],
    ["https://exam\u200Bple.com/", "url_malformed"], ["https://example.com/a b", "url_malformed"], ["https://example.com/\r\nHost: x", "url_malformed"], ["https:\\\\example.com", "url_malformed"], ["https://exa\tmple.com", "url_malformed"], ["//example.com", "url_malformed"], ["", "url_malformed"],
    [null, "url_malformed"], [["https://example.com"], "url_malformed"], [`https://example.com/${"a".repeat(500)}`, "url_too_long"],
  ])("refuses %j", (url, expected) => expect(problem(url)).toBe(expected));
});

describe("isPublicAddress", () => {
  it.each(["8.8.8.8", "1.1.1.1", "76.76.21.21", "172.15.0.1", "172.32.0.1", "100.63.255.255", "100.128.0.1", "198.17.0.1", "198.20.0.1", "223.255.255.255", "2606:4700:4700::1111", "2a00:1450:4001:81b::200e", "2001:4860:4860::8888", "2001:200::1"])("%s is public", (address) => expect(isPublicAddress(address)).toBe(true));
  it.each([
    "0.0.0.0", "0.1.2.3", "10.0.0.1", "10.255.255.255", "100.64.0.1", "100.127.255.255", "127.0.0.1", "127.255.255.255", "169.254.0.1", "169.254.169.254", "169.254.170.2", "100.100.100.200", "168.63.129.16", "172.16.0.1", "172.31.255.255", "192.0.0.1", "192.0.0.170", "192.0.2.1", "192.88.99.1",
    "192.168.0.1", "198.18.0.1", "198.19.255.255", "198.51.100.1", "203.0.113.1", "224.0.0.1", "239.255.255.255", "240.0.0.1", "255.255.255.255",
    "::", "::1", "::ffff:8.8.8.8", "::ffff:127.0.0.1", "::ffff:0:1", "::8.8.8.8", "64:ff9b::8.8.8.8", "64:ff9b:1::1", "100::1", "2001::1", "2001:0:53aa:64c::1", "2001:10::1", "2001:20::1", "2001:db8::1", "2002:7f00:1::", "2002:808:808::1",
    "3fff::1", "3fff:fff::1", "5f00::1", "fc00::1", "fd12:3456::1", "fd00:ec2::254", "::ffff:a9fe:a9fe", "::ffff:169.254.169.254", "64:ff9b::a9fe:a9fe", "2002:a9fe:a9fe::", "fe80::1", "fe80::1%en0", "febf::1", "fec0::1", "ff02::1", "2620:4f:8000::1",
    "", "localhost", "1.2.3", "1.2.3.4.5", "0x7f.0.0.1", "2130706433", "08.8.8.8", "[::1]", "8.8.8.8:80",
  ])("%j isn't", (address) => expect(isPublicAddress(address)).toBe(false));
});

describe("publicAddress", () => {
  it("gives one address that was checked, IPv4 first", async () => {
    expect(await publicAddress("example.com", found("2606:4700::1111", "1.1.1.1"))).toBe("1.1.1.1");
    expect(await publicAddress("example.com", found("2606:4700::1111"))).toBe("2606:4700::1111");
  });
  it.each([[["1.1.1.1", "127.0.0.1"]], [["10.0.0.1", "1.1.1.1"]], [["1.1.1.1", "::1"]], [["1.1.1.1", "2606:4700::1111", "fd00::1"]], [["nonsense"]]])("refuses %j, because one of them isn't public", async (addresses) => {
    await expect(publicAddress("example.com", found(...addresses))).rejects.toThrow("host_not_public");
  });
  it("refuses a host without an address", async () => {
    await expect(publicAddress("example.com", found())).rejects.toThrow("host_not_found");
    await expect(publicAddress("example.com", async () => { throw new Error("ENOTFOUND"); })).rejects.toBeInstanceOf(UnsafeRequest);
  });
});

describe("postPublic", () => {
  const sent = (answer: number | Error = 200) => vi.fn(async (_input: PinnedRequest) => { if (answer instanceof Error) throw answer; return answer; });
  it("resolves once, and connects to the address that was checked under the host's own name", async () => {
    // The second answer is what a rebinding attack would give.
    const resolve = vi.fn().mockResolvedValueOnce([{ address: "1.1.1.1" }]).mockResolvedValue([{ address: "127.0.0.1" }]);
    const send = sent();
    const result = await postPublic("https://example.com/hook?a=1", { "x-test": "1" }, "{}", { resolve, send });
    expect(result).toMatchObject({ status: 200, problem: null });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatchObject({ address: "1.1.1.1", host: "example.com", path: "/hook?a=1", body: "{}", headers: { "x-test": "1" } });
    expect(await postPublic("https://example.com/hook", {}, "{}", { resolve, send })).toMatchObject({ status: null, problem: "host_not_public" });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("sends nothing to an address in the URL or a bad URL", async () => {
    const send = sent();
    for (const url of ["https://127.0.0.1/", "http://example.com/", "https://example.com:444/", ""]) expect((await postPublic(url, {}, "{}", { resolve: found("1.1.1.1"), send })).problem).toMatch(/^url_/);
    expect(send).not.toHaveBeenCalled();
  });
  it.each([[204, null], [302, "redirect_not_followed"], [307, "redirect_not_followed"], [404, "http_status"], [500, "http_status"]])("reports HTTP %i as %s", async (status, expected) => {
    const send = sent(status);
    expect(await postPublic("https://example.com", {}, "{}", { resolve: found("1.1.1.1"), send })).toMatchObject({ status, problem: expected });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("turns errors into codes that say nothing about this network", async () => {
    const from = (error: Error) => postPublic("https://example.com", {}, "{}", { resolve: found("1.1.1.1"), send: sent(error) });
    expect((await from(Object.assign(new Error("connect ECONNREFUSED 1.1.1.1:443"), { code: "ECONNREFUSED" }))).problem).toBe("connection_failed");
    expect((await from(Object.assign(new Error("altnames"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" }))).problem).toBe("certificate_invalid");
  });
  it("gives up after the time limit, also while the name is being resolved", async () => {
    const never = () => new Promise<never>(() => undefined);
    expect((await postPublic("https://example.com", {}, "{}", { resolve: never, timeoutMs: 20 })).problem).toBe("timeout");
    expect((await postPublic("https://example.com", {}, "{}", { resolve: found("1.1.1.1"), send: never, timeoutMs: 20 })).problem).toBe("timeout");
  });
});

/** A real TLS connection. Only the port and the certificate authority differ from what a seller's server gets. */
describe("sendPinned", () => {
  const dir = mkdtempSync(join(tmpdir(), "pq402-tls-"));
  const asked: Array<{ url?: string; host?: string }> = [];
  let ca = "";
  let server: ReturnType<typeof createServer>;
  beforeAll(async () => {
    const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=shop.example.com", "-addext", "subjectAltName=DNS:shop.example.com"], { stdio: "ignore" });
    ca = readFileSync(cert, "utf8");
    server = createServer({ key: readFileSync(key), cert: ca }, (request, response) => {
      asked.push({ url: request.url, host: request.headers.host });
      if (request.url === "/slow") return;
      response.writeHead(request.url === "/moved" ? 307 : 204, { location: "/secret" }).end();
    });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  });
  afterAll(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  // The address was public when it was checked. Here the connection goes to the test's own server instead.
  const post = (path: string, host = "shop.example.com", timeoutMs = 5_000) => postPublic(`https://${host}${path}`, {}, "{}", {
    resolve: found("1.1.1.1"), timeoutMs, send: (input) => sendPinned({ ...input, address: "127.0.0.1", tls: { port: (server.address() as AddressInfo).port, ca } }),
  });
  it("sends under the host's name and never follows a redirect", async () => {
    asked.length = 0;
    expect(await post("/hook")).toMatchObject({ status: 204, problem: null });
    expect(await post("/moved")).toMatchObject({ status: 307, problem: "redirect_not_followed" });
    expect(asked).toEqual([{ url: "/hook", host: "shop.example.com" }, { url: "/moved", host: "shop.example.com" }]);
  });
  it("refuses a certificate for another name", async () => expect(await post("/hook", "other.example.com")).toMatchObject({ status: null, problem: "certificate_invalid" }));
  it("hangs up on a server that never answers", async () => expect(await post("/slow", undefined, 200)).toMatchObject({ status: null, problem: "timeout" }));
});
