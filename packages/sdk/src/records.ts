// Travel Rule records: the transfer, plus who sends and who receives it, in
// a subset of IVMS101 (the data model Travel Rule tools share). The fields
// follow the EU Transfer of Funds Regulation and Brazil's rules as Manifest
// reads them; check the official texts before claiming full coverage.

import { StrKey } from "@stellar/stellar-sdk";

/** The format tag every record carries; it changes when the shape does. */
export const RECORD_FORMAT = "manifest/travel-rule-record/v1";

// --- IVMS101 subset ----------------------------------------------------------

/** IVMS101 codes for a national identifier: ID card, passport, tax ID (CPF, CNPJ), LEI, registry number, other. */
export type NationalIdentifierType = "IDCD" | "CCPT" | "TXID" | "LEIX" | "RAID" | "MISC";

export interface GeographicAddress {
  addressType: "HOME" | "BIZZ" | "GEOG";
  streetName: string;
  buildingNumber: string;
  postcode: string;
  townName: string;
  countrySubDivision?: string;
  /** ISO 3166-1 alpha-2, such as "ES". */
  country: string;
}

export interface NationalIdentification {
  nationalIdentifier: string;
  nationalIdentifierType: NationalIdentifierType;
  countryOfIssue?: string;
}

export interface NaturalPerson {
  name: {
    nameIdentifier: {
      /** Family name(s). */
      primaryIdentifier: string;
      /** Given name(s). */
      secondaryIdentifier: string;
      naturalPersonNameIdentifierType: "LEGL";
    }[];
  };
  geographicAddress?: GeographicAddress[];
  nationalIdentification?: NationalIdentification;
  /** The person's customer number at their exchange. */
  customerIdentification?: string;
  dateAndPlaceOfBirth?: { dateOfBirth: string; placeOfBirth: string };
  countryOfResidence?: string;
}

export interface LegalPerson {
  name: { nameIdentifier: { legalPersonName: string; legalPersonNameIdentifierType: "LEGL" }[] };
  geographicAddress?: GeographicAddress[];
  /** An LEI goes here, with type LEIX. */
  nationalIdentification?: NationalIdentification;
  countryOfRegistration?: string;
}

export type Person = { naturalPerson: NaturalPerson } | { legalPerson: LegalPerson };

export interface Ivms101 {
  originator: { originatorPersons: Person[]; accountNumber: string[] };
  beneficiary: { beneficiaryPersons: Person[]; accountNumber: string[] };
  originatingVASP: { originatingVASP: Person };
  beneficiaryVASP: { beneficiaryVASP: Person };
}

// --- The record --------------------------------------------------------------

export interface TransferDetails {
  /**
   * The transfer ID: a u64 in decimal. It is the registry key, and the
   * payment carries it: as its memo ID, or for a token payment, as the muxed
   * ID of its destination.
   */
  transferId: string;
  /** The sending exchange's registry ID. */
  originatingVasp: string;
  /** The receiving exchange's registry ID. */
  beneficiaryVasp: string;
  /** In the asset's units, as a decimal such as "2000.00". */
  amount: string;
  /** "XLM", "CODE:ISSUER" for an issued asset, or "CODE:CONTRACT" for a token contract (C...). */
  asset: string;
  /** The Stellar account the payment goes to. */
  destination: string;
  /** The network passphrase, so a record can't be passed off on another network. */
  network: string;
}

export interface TravelRuleRecord {
  format: typeof RECORD_FORMAT;
  transfer: TransferDetails;
  ivms101: Ivms101;
}

// --- Building one ------------------------------------------------------------

/** What a record says about a customer. */
export interface PartyDetails {
  givenName: string;
  familyName: string;
  address?: GeographicAddress;
  nationalId?: NationalIdentification;
  customerId?: string;
  dateOfBirth?: string;
  placeOfBirth?: string;
}

/** What a record says about an exchange. */
export interface VaspDetails {
  legalName: string;
  country?: string;
  lei?: string;
}

export function naturalPerson(party: PartyDetails): Person {
  const person: NaturalPerson = {
    name: {
      nameIdentifier: [
        {
          primaryIdentifier: party.familyName,
          secondaryIdentifier: party.givenName,
          naturalPersonNameIdentifierType: "LEGL",
        },
      ],
    },
  };
  // Copies, so a record never shares objects with the data it was built from.
  if (party.address) {
    person.geographicAddress = [{ ...party.address }];
    person.countryOfResidence = party.address.country;
  }
  if (party.nationalId) person.nationalIdentification = { ...party.nationalId };
  if (party.customerId) person.customerIdentification = party.customerId;
  if (party.dateOfBirth && party.placeOfBirth) {
    person.dateAndPlaceOfBirth = { dateOfBirth: party.dateOfBirth, placeOfBirth: party.placeOfBirth };
  }
  return { naturalPerson: person };
}

export function legalPerson(vasp: VaspDetails): Person {
  const person: LegalPerson = {
    name: { nameIdentifier: [{ legalPersonName: vasp.legalName, legalPersonNameIdentifierType: "LEGL" }] },
  };
  if (vasp.lei) person.nationalIdentification = { nationalIdentifier: vasp.lei, nationalIdentifierType: "LEIX" };
  if (vasp.country) person.countryOfRegistration = vasp.country;
  return { legalPerson: person };
}

export function buildRecord(input: {
  transfer: TransferDetails;
  originator: PartyDetails;
  /** The originator's wallet address and account number at the sending exchange. */
  originatorAccounts: string[];
  beneficiary: PartyDetails;
  /** The beneficiary's wallet address and account number at the receiving exchange. */
  beneficiaryAccounts: string[];
  originatingVasp: VaspDetails;
  beneficiaryVasp: VaspDetails;
}): TravelRuleRecord {
  return {
    format: RECORD_FORMAT,
    transfer: { ...input.transfer },
    ivms101: {
      originator: { originatorPersons: [naturalPerson(input.originator)], accountNumber: [...input.originatorAccounts] },
      beneficiary: {
        beneficiaryPersons: [naturalPerson(input.beneficiary)],
        accountNumber: [...input.beneficiaryAccounts],
      },
      originatingVASP: { originatingVASP: legalPerson(input.originatingVasp) },
      beneficiaryVASP: { beneficiaryVASP: legalPerson(input.beneficiaryVasp) },
    },
  };
}

// --- Reading one -------------------------------------------------------------

/** A person's legal name as one line, such as "Ana Ejemplo Costa". */
export function personName(person: Person | undefined): string {
  if (!person) return "";
  if ("naturalPerson" in person) {
    const name = person.naturalPerson.name.nameIdentifier[0];
    return name ? `${name.secondaryIdentifier} ${name.primaryIdentifier}`.trim() : "";
  }
  return person.legalPerson.name.nameIdentifier[0]?.legalPersonName.trim() ?? "";
}

/** Where a person lives, or where a company is registered: an ISO country code, or null. */
export function personCountry(person: Person | undefined): string | null {
  if (!person) return null;
  if ("naturalPerson" in person) {
    const p = person.naturalPerson;
    return p.countryOfResidence ?? p.geographicAddress?.[0]?.country ?? null;
  }
  const p = person.legalPerson;
  return p.countryOfRegistration ?? p.geographicAddress?.[0]?.country ?? null;
}

/** The originator, beneficiary and both exchanges, each as its first listed person. */
export function recordParties(record: TravelRuleRecord) {
  const { ivms101 } = record;
  return {
    originator: ivms101.originator.originatorPersons[0],
    beneficiary: ivms101.beneficiary.beneficiaryPersons[0],
    originatingVasp: ivms101.originatingVASP.originatingVASP,
    beneficiaryVasp: ivms101.beneficiaryVASP.beneficiaryVASP,
  };
}

// --- Checking one against a rule set -----------------------------------------

export type RecordProfile = "eu" | "br";

export const PROFILES: Record<RecordProfile, { name: string; rule: string }> = {
  eu: { name: "EU", rule: "Transfer of Funds Regulation (EU) 2023/1113, Article 14" },
  br: { name: "Brazil", rule: "Banco Central do Brasil rules for virtual asset service providers" },
};

export interface Requirement {
  id: string;
  /** What the rule asks for, in plain words. */
  label: string;
  met: boolean;
}

/**
 * Checks a record against a rule set, one requirement at a time.
 *
 * Both sets need the originator's name, account and either address, ID
 * number and customer number or date and place of birth; the beneficiary's
 * name and account; and both exchanges' legal names. Brazil's adds a CPF
 * (person) or CNPJ (company) for each party who lives in Brazil.
 */
export function checkRecord(record: TravelRuleRecord, profile: RecordProfile): Requirement[] {
  const { originator, beneficiary, originatingVasp, beneficiaryVasp } = recordParties(record);
  const { ivms101 } = record;
  const requirements: Requirement[] = [
    { id: "originator.name", label: "Originator's full name", met: personName(originator) !== "" },
    {
      id: "originator.account",
      label: "Originator's wallet address or account number",
      met: ivms101.originator.accountNumber.some(filled),
    },
    {
      id: "originator.identity",
      label: "Originator's address, ID number and customer number, or date and place of birth",
      met: identifiesOriginator(originator),
    },
    { id: "beneficiary.name", label: "Beneficiary's full name", met: personName(beneficiary) !== "" },
    {
      id: "beneficiary.account",
      label: "Beneficiary's wallet address or account number",
      met: ivms101.beneficiary.accountNumber.some(filled),
    },
    {
      id: "vasps.names",
      label: "Both exchanges' legal names",
      met: personName(originatingVasp) !== "" && personName(beneficiaryVasp) !== "",
    },
  ];
  if (profile === "br") {
    for (const [role, person] of [
      ["originator", originator],
      ["beneficiary", beneficiary],
    ] as const) {
      if (personCountry(person) !== "BR") continue;
      const company = person !== undefined && "legalPerson" in person;
      requirements.push({
        id: `${role}.taxId`,
        label: `${role === "originator" ? "Originator" : "Beneficiary"}'s ${company ? "CNPJ" : "CPF"} (lives in Brazil)`,
        met: hasBrazilTaxId(person),
      });
    }
  }
  return requirements;
}

/** The labels of the requirements a record misses; empty when it's complete. */
export function missingFields(record: TravelRuleRecord, profile: RecordProfile): string[] {
  return checkRecord(record, profile)
    .filter((requirement) => !requirement.met)
    .map((requirement) => requirement.label);
}

function identifiesOriginator(person: Person | undefined): boolean {
  if (!person) return false;
  if ("legalPerson" in person) {
    // A company is identified by its address and registration number, such as an LEI.
    const p = person.legalPerson;
    return hasAddress(p.geographicAddress) && filled(p.nationalIdentification?.nationalIdentifier);
  }
  const p = person.naturalPerson;
  const byDocuments =
    hasAddress(p.geographicAddress) && filled(p.nationalIdentification?.nationalIdentifier) && filled(p.customerIdentification);
  const byBirth = filled(p.dateAndPlaceOfBirth?.dateOfBirth) && filled(p.dateAndPlaceOfBirth?.placeOfBirth);
  return byDocuments || byBirth;
}

function hasAddress(addresses: GeographicAddress[] | undefined): boolean {
  const address = addresses?.[0];
  return !!address && filled(address.townName) && filled(address.country) && (filled(address.streetName) || filled(address.postcode));
}

/** A CPF has 11 digits and a CNPJ 14; demo IDs carry a TEST prefix. */
function hasBrazilTaxId(person: Person | undefined): boolean {
  if (!person) return false;
  const company = "legalPerson" in person;
  const id = company ? person.legalPerson.nationalIdentification : person.naturalPerson.nationalIdentification;
  if (!id || id.nationalIdentifierType !== "TXID" || (id.countryOfIssue && id.countryOfIssue !== "BR")) return false;
  const digits = id.nationalIdentifier.replace(/^TEST/, "").replace(/[.\-/\s]/g, "");
  return company ? /^\d{14}$/.test(digits) : /^\d{11}$/.test(digits);
}

function filled(value: string | undefined): boolean {
  return typeof value === "string" && value.trim() !== "";
}

// --- Demo data guard ---------------------------------------------------------

/**
 * Where a record carries an ID number that doesn't start with TEST: customer
 * numbers, national IDs, LEIs and account numbers (Stellar addresses aside).
 * The demo refuses such records, so real personal data can't slip in.
 */
export function nonTestIds(record: TravelRuleRecord): string[] {
  const found: string[] = [];
  const check = (path: string, value: string | undefined) => {
    if (value !== undefined && !value.startsWith("TEST")) found.push(path);
  };
  const { ivms101 } = record;
  const accounts = [
    ["ivms101.originator.accountNumber", ivms101.originator.accountNumber],
    ["ivms101.beneficiary.accountNumber", ivms101.beneficiary.accountNumber],
  ] as const;
  for (const [path, list] of accounts) {
    list.forEach((account, i) => {
      if (!StrKey.isValidEd25519PublicKey(account) && !StrKey.isValidContract(account)) check(`${path}[${i}]`, account);
    });
  }
  const people = [
    ...ivms101.originator.originatorPersons.map((p, i) => [`ivms101.originator.originatorPersons[${i}]`, p] as const),
    ...ivms101.beneficiary.beneficiaryPersons.map((p, i) => [`ivms101.beneficiary.beneficiaryPersons[${i}]`, p] as const),
    ["ivms101.originatingVASP.originatingVASP", ivms101.originatingVASP.originatingVASP] as const,
    ["ivms101.beneficiaryVASP.beneficiaryVASP", ivms101.beneficiaryVASP.beneficiaryVASP] as const,
  ];
  for (const [path, person] of people) {
    if ("naturalPerson" in person) {
      const p = person.naturalPerson;
      check(`${path}.naturalPerson.nationalIdentification`, p.nationalIdentification?.nationalIdentifier);
      check(`${path}.naturalPerson.customerIdentification`, p.customerIdentification);
    } else {
      check(`${path}.legalPerson.nationalIdentification`, person.legalPerson.nationalIdentification?.nationalIdentifier);
    }
  }
  return found;
}

/** Fields that hold codes, such as "LEGL" or "HOME", rather than details about a person. */
const CODE_FIELDS = new Set([
  "naturalPersonNameIdentifierType",
  "legalPersonNameIdentifierType",
  "addressType",
  "nationalIdentifierType",
]);
/** Shorter text, such as a country code, can turn up in any bytes by chance. */
const MIN_DETAIL_LENGTH = 4;

/**
 * The record's personal details as text, for checking that a transaction
 * holds none of them: each string about the originator or the beneficiary
 * (names, ID and customer numbers, birth dates and places, addresses) of at
 * least 4 characters, once each. Codes and Stellar addresses are left out: a
 * payment names its destination on-chain anyway.
 */
export function personalDetails(record: TravelRuleRecord): string[] {
  const found = new Set<string>();
  const walk = (value: unknown, field?: string): void => {
    if (field !== undefined && CODE_FIELDS.has(field)) return;
    if (typeof value === "string") {
      const text = value.trim();
      const isAddress = StrKey.isValidEd25519PublicKey(text) || StrKey.isValidContract(text);
      if (text.length >= MIN_DETAIL_LENGTH && !isAddress) found.add(text);
    } else if (Array.isArray(value)) {
      value.forEach((item) => walk(item));
    } else if (typeof value === "object" && value !== null) {
      for (const [key, item] of Object.entries(value)) walk(item, key);
    }
  };
  walk(record.ivms101.originator);
  walk(record.ivms101.beneficiary);
  return [...found];
}

// --- Parsing one from untrusted JSON -----------------------------------------

/** A record that isn't in the expected shape; `path` says where. */
export class RecordFormatError extends Error {
  readonly path: string;
  constructor(path: string, problem: string) {
    super(`The record isn't in the expected format: ${path} ${problem}.`);
    this.name = "RecordFormatError";
    this.path = path;
  }
}

const NAME_TYPES = new Set(["LEGL"]);
const ADDRESS_TYPES = new Set(["HOME", "BIZZ", "GEOG"]);
const ID_TYPES = new Set(["IDCD", "CCPT", "TXID", "LEIX", "RAID", "MISC"]);
const TRANSFER_FIELDS = [
  "transferId",
  "originatingVasp",
  "beneficiaryVasp",
  "amount",
  "asset",
  "destination",
  "network",
] as const;

/**
 * Checks that a value, such as one just decrypted, is a record in this
 * format, field by field, and returns it typed. Throws RecordFormatError.
 * Unknown fields are kept: they are part of what was hashed.
 */
export function parseRecord(value: unknown): TravelRuleRecord {
  const record = object(value, "record");
  if (record.format !== RECORD_FORMAT) throw new RecordFormatError("record.format", `isn't "${RECORD_FORMAT}"`);
  const transfer = object(record.transfer, "record.transfer");
  for (const field of TRANSFER_FIELDS) text(transfer[field], `record.transfer.${field}`);
  const ivms = object(record.ivms101, "record.ivms101");

  const originator = object(ivms.originator, "ivms101.originator");
  persons(originator.originatorPersons, "ivms101.originator.originatorPersons");
  texts(originator.accountNumber, "ivms101.originator.accountNumber");
  const beneficiary = object(ivms.beneficiary, "ivms101.beneficiary");
  persons(beneficiary.beneficiaryPersons, "ivms101.beneficiary.beneficiaryPersons");
  texts(beneficiary.accountNumber, "ivms101.beneficiary.accountNumber");
  personShape(object(ivms.originatingVASP, "ivms101.originatingVASP").originatingVASP, "ivms101.originatingVASP.originatingVASP");
  personShape(object(ivms.beneficiaryVASP, "ivms101.beneficiaryVASP").beneficiaryVASP, "ivms101.beneficiaryVASP.beneficiaryVASP");
  return value as TravelRuleRecord;
}

function persons(value: unknown, path: string): void {
  if (!Array.isArray(value) || value.length === 0) throw new RecordFormatError(path, "should list at least one person");
  value.forEach((person, i) => personShape(person, `${path}[${i}]`));
}

function personShape(value: unknown, path: string): void {
  const person = object(value, path);
  if ("naturalPerson" in person) {
    const p = object(person.naturalPerson, `${path}.naturalPerson`);
    const names = list(object(p.name, `${path}.naturalPerson.name`).nameIdentifier, `${path}.naturalPerson.name.nameIdentifier`);
    names.forEach((entry, i) => {
      const at = `${path}.naturalPerson.name.nameIdentifier[${i}]`;
      const name = object(entry, at);
      text(name.primaryIdentifier, `${at}.primaryIdentifier`);
      text(name.secondaryIdentifier, `${at}.secondaryIdentifier`);
      code(name.naturalPersonNameIdentifierType, NAME_TYPES, `${at}.naturalPersonNameIdentifierType`);
    });
    addresses(p.geographicAddress, `${path}.naturalPerson.geographicAddress`);
    nationalId(p.nationalIdentification, `${path}.naturalPerson.nationalIdentification`);
    optionalText(p.customerIdentification, `${path}.naturalPerson.customerIdentification`);
    optionalText(p.countryOfResidence, `${path}.naturalPerson.countryOfResidence`);
    if (p.dateAndPlaceOfBirth !== undefined) {
      const birth = object(p.dateAndPlaceOfBirth, `${path}.naturalPerson.dateAndPlaceOfBirth`);
      text(birth.dateOfBirth, `${path}.naturalPerson.dateAndPlaceOfBirth.dateOfBirth`);
      text(birth.placeOfBirth, `${path}.naturalPerson.dateAndPlaceOfBirth.placeOfBirth`);
    }
  } else if ("legalPerson" in person) {
    const p = object(person.legalPerson, `${path}.legalPerson`);
    const names = list(object(p.name, `${path}.legalPerson.name`).nameIdentifier, `${path}.legalPerson.name.nameIdentifier`);
    names.forEach((entry, i) => {
      const at = `${path}.legalPerson.name.nameIdentifier[${i}]`;
      const name = object(entry, at);
      text(name.legalPersonName, `${at}.legalPersonName`);
      code(name.legalPersonNameIdentifierType, NAME_TYPES, `${at}.legalPersonNameIdentifierType`);
    });
    addresses(p.geographicAddress, `${path}.legalPerson.geographicAddress`);
    nationalId(p.nationalIdentification, `${path}.legalPerson.nationalIdentification`);
    optionalText(p.countryOfRegistration, `${path}.legalPerson.countryOfRegistration`);
  } else {
    throw new RecordFormatError(path, "should be a naturalPerson or a legalPerson");
  }
}

function addresses(value: unknown, path: string): void {
  if (value === undefined) return;
  list(value, path).forEach((entry, i) => {
    const at = `${path}[${i}]`;
    const address = object(entry, at);
    code(address.addressType, ADDRESS_TYPES, `${at}.addressType`);
    for (const field of ["streetName", "buildingNumber", "postcode", "townName", "country"]) {
      text(address[field], `${at}.${field}`);
    }
    optionalText(address.countrySubDivision, `${at}.countrySubDivision`);
  });
}

function nationalId(value: unknown, path: string): void {
  if (value === undefined) return;
  const id = object(value, path);
  text(id.nationalIdentifier, `${path}.nationalIdentifier`);
  code(id.nationalIdentifierType, ID_TYPES, `${path}.nationalIdentifierType`);
  optionalText(id.countryOfIssue, `${path}.countryOfIssue`);
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new RecordFormatError(path, "should be an object");
  }
  return value as Record<string, unknown>;
}

function list(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw new RecordFormatError(path, "should be a list");
  return value;
}

function text(value: unknown, path: string): void {
  if (typeof value !== "string") throw new RecordFormatError(path, "should be text");
}

function optionalText(value: unknown, path: string): void {
  if (value !== undefined) text(value, path);
}

function texts(value: unknown, path: string): void {
  list(value, path).forEach((item, i) => text(item, `${path}[${i}]`));
}

function code(value: unknown, allowed: Set<string>, path: string): void {
  if (typeof value !== "string" || !allowed.has(value)) {
    throw new RecordFormatError(path, `should be one of ${[...allowed].join(", ")}`);
  }
}
