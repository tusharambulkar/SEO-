const test = require("node:test");
const assert = require("node:assert/strict");
const { isPublicAddress, validateAndResolve } = require("../src/services/url-safety");

test("rejects loopback, private, link-local, and reserved IP ranges", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.4", "169.254.1.1", "::1", "fc00::1", "fe80::1"]) {
    assert.equal(isPublicAddress(address), false, `${address} must not be public`);
  }
});

test("accepts globally routable IPv4 and IPv6 addresses", () => {
  assert.equal(isPublicAddress("8.8.8.8"), true);
  assert.equal(isPublicAddress("2606:4700:4700::1111"), true);
});

test("rejects local hosts, embedded credentials, and non-web protocols", async () => {
  await assert.rejects(validateAndResolve("http://127.0.0.1/"), { status: 400 });
  await assert.rejects(validateAndResolve("http://localhost/"), { status: 400 });
  await assert.rejects(validateAndResolve("https://user:pass@example.com/"), { status: 400 });
  await assert.rejects(validateAndResolve("file:///C:/Windows/win.ini"), { status: 400 });
});
