import { expect, test } from "bun:test";
import { clientIp } from "./client-ip";

const forwarded = (value: string) => new Headers({ "X-Forwarded-For": value });

test("use the rightmost untrusted hop only behind configured proxies", () => {
  const h = forwarded("203.0.113.5, 192.0.2.1, 10.0.0.1, 2001:db8::a");

  expect(clientIp(h, [])).toBeNull();
  expect(clientIp(h, ["10.0.0.0/8", "2001:db8::a"])).toBe("192.0.2.1");
  expect(clientIp(h, ["2001:db8::/32"])).toBe("10.0.0.1");
  expect(clientIp(forwarded("192.0.2.1, broken"), ["10.0.0.1"])).toBeNull();
  expect(clientIp(forwarded("2001:0db8:0::3"), ["10.0.0.1"])).toBe("2001:db8::3");
  expect(clientIp(forwarded("10.0.0.1"), ["10.0.0.1"])).toBeNull();
});
