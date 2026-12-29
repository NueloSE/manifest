import { describe, expect, it } from "vitest";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import {
  checkRecord,
  DEMO_EXCHANGES,
  FAKE_CUSTOMERS,
  fakeCustomer,
  fakeCustomerByAccount,
  fakeCustomersOf,
  fakeTransferRecord,
  missingFields,
  nonTestIds,
  parseRecord,
  personCountry,
  personName,
  personalDetails,
  RecordFormatError,
  recordParties,
  type NaturalPerson,
  type TravelRuleRecord,
} from "../src/index.ts";

// Valid addresses from fixed seeds, so the tests never change.
const EXCHANGE_A_ACCOUNT = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 10)).publicKey();
const EXCHANGE_B_ACCOUNT = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 11)).publicKey();
const DEMOEUR_ISSUER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 12)).publicKey();

function anaToLucas(): TravelRuleRecord {
  return fakeTransferRecord({
    transfer: {
      transferId: "7314912005118437",
      originatingVasp: "exchange_a",
      beneficiaryVasp: "exchange_b",
      amount: "2000.00",
      asset: `DEMOEUR:${DEMOEUR_ISSUER}`,
      destination: EXCHANGE_B_ACCOUNT,
      network: "Test SDF Network ; September 2015",
    },
    sourceAccount: EXCHANGE_A_ACCOUNT,
  });
}

function originatorOf(record: TravelRuleRecord): NaturalPerson {
  const person = record.ivms101.originator.originatorPersons[0]!;
  if (!("naturalPerson" in person)) throw new Error("expected a natural person");
  return person.naturalPerson;
}

describe("fake customers", () => {
  it("are obviously fake: every ID starts with TEST", () => {
    for (const customer of FAKE_CUSTOMERS) {
      expect(customer.customerId, customer.handle).toMatch(/^TEST/);
      expect(customer.accountNumber, customer.handle).toMatch(/^TEST/);
      expect(customer.nationalId?.nationalIdentifier, customer.handle).toMatch(/^TEST/);
    }
    for (const exchange of Object.values(DEMO_EXCHANGES)) expect(exchange.lei).toMatch(/^TEST.{16}$/);
  });

  it("have unique handles and account numbers", () => {
    expect(new Set(FAKE_CUSTOMERS.map((c) => c.handle)).size).toBe(FAKE_CUSTOMERS.length);
    expect(new Set(FAKE_CUSTOMERS.map((c) => c.accountNumber)).size).toBe(FAKE_CUSTOMERS.length);
  });

  it("are found by handle, by exchange and by account number", () => {
    expect(fakeCustomer("lucas").givenName).toBe("Lucas");
    expect(() => fakeCustomer("nobody")).toThrow(RangeError);
    expect(fakeCustomersOf("exchange_b").map((c) => c.handle)).toEqual(["lucas", "mariana"]);
    expect(fakeCustomerByAccount("exchange_b", "TEST-B-ACC-2001")?.handle).toBe("lucas");
    expect(fakeCustomerByAccount("exchange_a", "TEST-B-ACC-2001")).toBeNull();
  });
});

describe("fakeTransferRecord", () => {
  it("builds Ana's transfer to Lucas in IVMS101 shape", () => {
    const record = anaToLucas();
    const parties = recordParties(record);
    expect(personName(parties.originator)).toBe("Ana Ejemplo Costa");
    expect(personName(parties.beneficiary)).toBe("Lucas Ejemplo Costa");
    expect(personName(parties.originatingVasp)).toBe("Exchange A Demo, S.L.");
    expect(personName(parties.beneficiaryVasp)).toBe("Exchange B Demo Ltda.");
    expect(personCountry(parties.originator)).toBe("ES");
    expect(personCountry(parties.beneficiary)).toBe("BR");
    expect(record.ivms101.originator.accountNumber).toEqual([EXCHANGE_A_ACCOUNT, "TEST-A-ACC-1001"]);
    expect(record.ivms101.beneficiary.accountNumber).toEqual([EXCHANGE_B_ACCOUNT, "TEST-B-ACC-2001"]);
    expect(originatorOf(record).name.nameIdentifier[0]).toEqual({
      primaryIdentifier: "Ejemplo Costa",
      secondaryIdentifier: "Ana",
      naturalPersonNameIdentifierType: "LEGL",
    });
  });

  it("uses the receiving exchange's own name when discovery found one", () => {
    const base = anaToLucas();
    const record = fakeTransferRecord({
      transfer: base.transfer,
      sourceAccount: EXCHANGE_A_ACCOUNT,
      beneficiaryVasp: { legalName: "Exchange B Demo Ltda. (from its stellar.toml)" },
    });
    expect(personName(recordParties(record).beneficiaryVasp)).toBe("Exchange B Demo Ltda. (from its stellar.toml)");
  });

  it("copies the demo data, which stays frozen", () => {
    const record = anaToLucas();
    originatorOf(record).nationalIdentification!.nationalIdentifier = "TEST-CHANGED";
    originatorOf(record).geographicAddress![0]!.townName = "Elsewhere";
    expect(fakeCustomer("ana").nationalId?.nationalIdentifier).toBe("TEST12345678Z");
    expect(fakeCustomer("ana").address?.townName).toBe("Madrid");
    expect(originatorOf(anaToLucas()).nationalIdentification?.nationalIdentifier).toBe("TEST12345678Z");
    expect(() => {
      (fakeCustomer("ana").nationalId as { nationalIdentifier: string }).nationalIdentifier = "x";
    }).toThrow(TypeError);
  });

  it("passes its own format check and carries only TEST IDs", () => {
    const record = anaToLucas();
    expect(parseRecord(JSON.parse(JSON.stringify(record)))).toEqual(record);
    expect(nonTestIds(record)).toEqual([]);
  });
});

describe("checkRecord", () => {
  it("finds Ana's record complete for the EU and for Brazil", () => {
    const record = anaToLucas();
    expect(missingFields(record, "eu")).toEqual([]);
    expect(missingFields(record, "br")).toEqual([]);
    // Brazil's rules add a CPF for Lucas, who lives there, but not for Ana.
    expect(checkRecord(record, "br").map((r) => r.id)).toContain("beneficiary.taxId");
    expect(checkRecord(record, "br").map((r) => r.id)).not.toContain("originator.taxId");
    expect(checkRecord(record, "eu").map((r) => r.id)).not.toContain("beneficiary.taxId");
  });

  it("accepts date and place of birth instead of address and documents", () => {
    const record = anaToLucas();
    const ana = originatorOf(record);
    delete ana.geographicAddress;
    delete ana.nationalIdentification;
    expect(missingFields(record, "eu")).toEqual([]);
    delete ana.dateAndPlaceOfBirth;
    expect(missingFields(record, "eu")).toEqual([
      "Originator's address, ID number and customer number, or date and place of birth",
    ]);
  });

  it("needs the customer number alongside the address and ID number", () => {
    const record = anaToLucas();
    const ana = originatorOf(record);
    delete ana.dateAndPlaceOfBirth;
    expect(missingFields(record, "eu")).toEqual([]);
    delete ana.customerIdentification;
    expect(missingFields(record, "eu")).toHaveLength(1);
  });

  it("flags a missing name, account or exchange name", () => {
    const record = anaToLucas();
    record.ivms101.beneficiary.accountNumber = [];
    originatorOf(record).name.nameIdentifier = [];
    const vasp = record.ivms101.beneficiaryVASP.beneficiaryVASP;
    if ("legalPerson" in vasp) vasp.legalPerson.name.nameIdentifier[0]!.legalPersonName = " ";
    expect(missingFields(record, "eu")).toEqual([
      "Originator's full name",
      "Beneficiary's wallet address or account number",
      "Both exchanges' legal names",
    ]);
  });

  it("needs a CPF of the right length for a beneficiary in Brazil", () => {
    const record = anaToLucas();
    const lucas = record.ivms101.beneficiary.beneficiaryPersons[0]!;
    if (!("naturalPerson" in lucas)) throw new Error("expected a natural person");
    const id = lucas.naturalPerson.nationalIdentification!;
    id.nationalIdentifier = "TEST123.456.789-09";
    expect(missingFields(record, "br")).toEqual([]);
    id.nationalIdentifier = "TEST1234";
    expect(missingFields(record, "br")).toEqual(["Beneficiary's CPF (lives in Brazil)"]);
    id.nationalIdentifier = "TEST12345678909";
    id.nationalIdentifierType = "CCPT";
    expect(missingFields(record, "br")).toEqual(["Beneficiary's CPF (lives in Brazil)"]);
    // The EU's rules don't ask for it.
    expect(missingFields(record, "eu")).toEqual([]);
  });
});

describe("nonTestIds", () => {
  it("finds IDs that look real, but not Stellar addresses", () => {
    const record = anaToLucas();
    originatorOf(record).nationalIdentification!.nationalIdentifier = "12345678Z";
    record.ivms101.beneficiary.accountNumber.push("ES9121000418450200051332");
    expect(nonTestIds(record)).toEqual([
      "ivms101.beneficiary.accountNumber[2]",
      "ivms101.originator.originatorPersons[0].naturalPerson.nationalIdentification",
    ]);
  });
});

describe("personalDetails", () => {
  it("lists what a transaction must not hold: names, IDs, dates and addresses, but no codes or Stellar addresses", () => {
    const details = personalDetails(anaToLucas());
    expect(details).toEqual(
      expect.arrayContaining([
        "Ejemplo Costa",
        "TEST12345678Z",
        "TEST-A-1001",
        "TEST-A-ACC-1001",
        "1991-03-14",
        "Madrid, Spain",
        "Calle de la Prueba",
        "28013",
        "Madrid",
      ]),
    );
    expect(details).not.toContain("LEGL");
    expect(details).not.toContain("HOME");
    expect(details).not.toContain("IDCD");
    expect(details).not.toContain("ES");
    expect(details.some((text) => StrKey.isValidEd25519PublicKey(text))).toBe(false);
    expect(new Set(details).size).toBe(details.length);
  });

  it("covers both people in the record", () => {
    const lucas = fakeCustomer("lucas");
    expect(personalDetails(anaToLucas())).toEqual(expect.arrayContaining([lucas.familyName, lucas.customerId]));
  });
});

describe("parseRecord", () => {
  it("says where a record goes wrong", () => {
    const bad = (change: (r: Record<string, any>) => void) => {
      const record = JSON.parse(JSON.stringify(anaToLucas()));
      change(record);
      return () => parseRecord(record);
    };
    expect(() => parseRecord("text")).toThrow(RecordFormatError);
    expect(bad((r) => (r.format = "other/v9"))).toThrow(/record\.format/);
    expect(bad((r) => delete r.transfer.amount)).toThrow(/record\.transfer\.amount should be text/);
    expect(bad((r) => (r.ivms101.originator.originatorPersons = []))).toThrow(/at least one person/);
    expect(bad((r) => (r.ivms101.originator.accountNumber = [7]))).toThrow(/accountNumber\[0\] should be text/);
    expect(
      bad((r) => (r.ivms101.beneficiary.beneficiaryPersons[0].naturalPerson.name.nameIdentifier[0].primaryIdentifier = {})),
    ).toThrow(/beneficiaryPersons\[0\]\.naturalPerson\.name\.nameIdentifier\[0\]\.primaryIdentifier/);
    expect(bad((r) => (r.ivms101.originatingVASP.originatingVASP = { robot: {} }))).toThrow(/naturalPerson or a legalPerson/);
    expect(
      bad((r) => (r.ivms101.originator.originatorPersons[0].naturalPerson.nationalIdentification.nationalIdentifierType = "SSN")),
    ).toThrow(/should be one of IDCD/);
  });

  it("keeps fields it doesn't know, since they're part of what was hashed", () => {
    const record = JSON.parse(JSON.stringify(anaToLucas()));
    record.transfer.note = "extra";
    expect((parseRecord(record).transfer as unknown as Record<string, unknown>).note).toBe("extra");
  });
});
