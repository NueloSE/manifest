// How the pages write amounts and addresses. Amounts arrive as decimal
// strings and stay strings here, so no value passes through floating point
// and the server and the browser render the same text.

/** Puts a comma between each group of three digits: "1500" becomes "1,500". */
function groupDigits(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** A euro amount such as "1500.00" or "1500" as "€1,500.00". */
export function formatEuros(amount: string): string {
  const [whole = "0", fraction = ""] = amount.split(".");
  return `€${groupDigits(whole)}.${fraction.padEnd(2, "0").slice(0, 2)}`;
}

/** A whole number of euros, such as 1000, as "€1,000". */
export function formatWholeEuros(euros: number): string {
  return `€${groupDigits(String(Math.trunc(euros)))}`;
}

/** A Stellar amount such as "1500.0000000" with its asset code, without trailing zeros: "1,500 DEMOEUR". */
export function formatAssetAmount(amount: string, asset: string): string {
  const [whole = "0", fraction = ""] = amount.split(".");
  const decimals = fraction.replace(/0+$/, "");
  return `${groupDigits(whole)}${decimals ? `.${decimals}` : ""} ${asset}`;
}

/** The first and last `chars` characters with an ellipsis between, such as "GD5Q…UWI2". */
export function truncateMiddle(text: string, chars = 4): string {
  return text.length <= chars * 2 + 1 ? text : `${text.slice(0, chars)}…${text.slice(-chars)}`;
}
