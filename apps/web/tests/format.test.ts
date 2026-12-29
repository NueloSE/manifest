import { describe, expect, it } from "vitest";
import { formatAssetAmount, formatDateTime, formatElapsed, formatEuros, formatWholeEuros, truncateMiddle } from "@/lib/format";
import { errorText, isUserRejection } from "@/lib/wallet";

describe("formatEuros", () => {
  it.each([
    ["1500.00", "€1,500.00"],
    ["1500", "€1,500.00"],
    ["0.5", "€0.50"],
    ["999.99", "€999.99"],
    ["10000.00", "€10,000.00"],
    ["1234567.8", "€1,234,567.80"],
  ])("writes %s as %s", (amount, expected) => {
    expect(formatEuros(amount)).toBe(expected);
  });
});

describe("formatWholeEuros", () => {
  it("groups thousands", () => {
    expect(formatWholeEuros(1000)).toBe("€1,000");
    expect(formatWholeEuros(10_000)).toBe("€10,000");
    expect(formatWholeEuros(100)).toBe("€100");
  });
});

describe("formatAssetAmount", () => {
  it.each([
    ["1500.0000000", "DEMOEUR", "1,500 DEMOEUR"],
    ["15.0000000", "XLM", "15 XLM"],
    ["0.0100000", "XLM", "0.01 XLM"],
    ["1234.5670000", "DEMOEUR", "1,234.567 DEMOEUR"],
    ["0.0000001", "XLM", "0.0000001 XLM"],
  ])("writes %s %s as %s", (amount, asset, expected) => {
    expect(formatAssetAmount(amount, asset)).toBe(expected);
  });
});

describe("truncateMiddle", () => {
  const address = "GD5QKKVB2VV4Q2O5PBQK7XLLCBMRUJYGW7ZLXVOQEUJFSJF4Z2ESUWI2";

  it("keeps the first and last characters", () => {
    expect(truncateMiddle(address)).toBe("GD5Q…UWI2");
    expect(truncateMiddle(address, 6)).toBe("GD5QKK…ESUWI2");
  });

  it("leaves short text alone", () => {
    expect(truncateMiddle("123456789")).toBe("123456789");
  });
});

describe("wallet errors", () => {
  it("treats closing or declining in the wallet as the person's choice", () => {
    expect(isUserRejection({ code: -1, message: "The user closed the modal." })).toBe(true);
    expect(isUserRejection(new Error("User declined access"))).toBe(true);
    expect(isUserRejection("Request rejected by the user")).toBe(true);
    expect(isUserRejection({ code: 4001, message: "User denied the request" })).toBe(true);
  });

  it("treats anything else as a failure", () => {
    expect(isUserRejection(new Error("Failed to fetch"))).toBe(false);
    expect(isUserRejection({ code: -3, message: "Please set the wallet first" })).toBe(false);
  });

  it("reads the message of whatever a wallet throws", () => {
    expect(errorText(new Error("boom"))).toBe("boom");
    expect(errorText({ code: -3, message: "Please set the wallet first" })).toBe("Please set the wallet first");
    expect(errorText("plain")).toBe("plain");
  });
});

describe("formatDateTime", () => {
  it("writes a time in UTC, the same on the server and in the browser", () => {
    expect(formatDateTime("2026-12-29T10:33:05.123Z")).toBe("29 Dec 2026, 10:33:05 UTC");
    expect(formatDateTime("2027-01-01T00:00:00Z")).toBe("1 Jan 2027, 00:00:00 UTC");
  });
});

describe("formatElapsed", () => {
  it("writes seconds, minutes or hours since the start", () => {
    expect(formatElapsed(0)).toBe("+0 s");
    expect(formatElapsed(6.4)).toBe("+6 s");
    expect(formatElapsed(60)).toBe("+1 min");
    expect(formatElapsed(125)).toBe("+2 min 5 s");
    expect(formatElapsed(3600 + 180)).toBe("+1 h 3 min");
    expect(formatElapsed(-2)).toBe("+0 s");
  });
});
