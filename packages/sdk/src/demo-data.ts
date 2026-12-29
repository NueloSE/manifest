// Demo data: the two demo exchanges and their customers. Every person here
// is made up, the surnames say so (Ejemplo, Muestra, Exemplo: "example"),
// and every ID number starts with TEST.

import { buildRecord, type PartyDetails, type TransferDetails, type TravelRuleRecord, type VaspDetails } from "./records.ts";

export interface FakeCustomer extends PartyDetails {
  /** A short name for the person, such as "ana". */
  handle: string;
  /** The registry ID of the exchange the person is a customer of. */
  vasp: string;
  customerId: string;
  /** The person's account number at their exchange. */
  accountNumber: string;
}

/** Freezes a value and everything in it, so shared demo data can't be changed by accident. */
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

/** The demo exchanges' legal identities, by registry ID. */
export const DEMO_EXCHANGES: Readonly<Record<string, VaspDetails & { city: string }>> = deepFreeze({
  exchange_a: { legalName: "Exchange A Demo, S.L.", country: "ES", lei: "TEST00DEMOEXCHANGEA1", city: "Madrid" },
  exchange_b: { legalName: "Exchange B Demo Ltda.", country: "BR", lei: "TEST00DEMOEXCHANGEB1", city: "São Paulo" },
});

export const FAKE_CUSTOMERS: readonly FakeCustomer[] = deepFreeze([
  {
    handle: "ana",
    vasp: "exchange_a",
    givenName: "Ana",
    familyName: "Ejemplo Costa",
    address: {
      addressType: "HOME",
      streetName: "Calle de la Prueba",
      buildingNumber: "12",
      postcode: "28013",
      townName: "Madrid",
      country: "ES",
    },
    nationalId: { nationalIdentifier: "TEST12345678Z", nationalIdentifierType: "IDCD", countryOfIssue: "ES" },
    customerId: "TEST-A-1001",
    accountNumber: "TEST-A-ACC-1001",
    dateOfBirth: "1991-03-14",
    placeOfBirth: "Madrid, Spain",
  },
  {
    handle: "javier",
    vasp: "exchange_a",
    givenName: "Javier",
    familyName: "Muestra Ruiz",
    address: {
      addressType: "HOME",
      streetName: "Avenida Ficticia",
      buildingNumber: "7",
      postcode: "08001",
      townName: "Barcelona",
      country: "ES",
    },
    nationalId: { nationalIdentifier: "TEST87654321X", nationalIdentifierType: "IDCD", countryOfIssue: "ES" },
    customerId: "TEST-A-1002",
    accountNumber: "TEST-A-ACC-1002",
    dateOfBirth: "1987-11-02",
    placeOfBirth: "Barcelona, Spain",
  },
  {
    handle: "lucas",
    vasp: "exchange_b",
    givenName: "Lucas",
    familyName: "Ejemplo Costa",
    address: {
      addressType: "HOME",
      streetName: "Rua do Teste",
      buildingNumber: "45",
      postcode: "01310-100",
      townName: "São Paulo",
      countrySubDivision: "SP",
      country: "BR",
    },
    nationalId: { nationalIdentifier: "TEST12345678909", nationalIdentifierType: "TXID", countryOfIssue: "BR" },
    customerId: "TEST-B-2001",
    accountNumber: "TEST-B-ACC-2001",
    dateOfBirth: "1994-07-21",
    placeOfBirth: "Madrid, Spain",
  },
  {
    handle: "mariana",
    vasp: "exchange_b",
    givenName: "Mariana",
    familyName: "Exemplo Souza",
    address: {
      addressType: "HOME",
      streetName: "Avenida Fictícia",
      buildingNumber: "100",
      postcode: "20040-002",
      townName: "Rio de Janeiro",
      countrySubDivision: "RJ",
      country: "BR",
    },
    nationalId: { nationalIdentifier: "TEST98765432100", nationalIdentifierType: "TXID", countryOfIssue: "BR" },
    customerId: "TEST-B-2002",
    accountNumber: "TEST-B-ACC-2002",
    dateOfBirth: "1989-05-09",
    placeOfBirth: "Rio de Janeiro, Brazil",
  },
]);

/** The fake customer with this handle; throws for an unknown one. */
export function fakeCustomer(handle: string): FakeCustomer {
  const customer = FAKE_CUSTOMERS.find((c) => c.handle === handle);
  if (!customer) throw new RangeError(`There's no fake customer "${handle}".`);
  return customer;
}

/** The fake customers of one exchange. */
export function fakeCustomersOf(vasp: string): FakeCustomer[] {
  return FAKE_CUSTOMERS.filter((c) => c.vasp === vasp);
}

/** The fake customer whose account number at `vasp` this is, or null. */
export function fakeCustomerByAccount(vasp: string, accountNumber: string): FakeCustomer | null {
  return FAKE_CUSTOMERS.find((c) => c.vasp === vasp && c.accountNumber === accountNumber) ?? null;
}

/**
 * A complete record for a transfer between two fake customers: Ana to Lucas
 * unless told otherwise. Each side's accounts are the Stellar account the
 * payment leaves or reaches, then the person's account number.
 */
export function fakeTransferRecord(input: {
  transfer: TransferDetails;
  /** The sending exchange's Stellar account, which the payment comes from. */
  sourceAccount: string;
  originator?: string;
  beneficiary?: string;
  /** Defaults to DEMO_EXCHANGES; pass what discovery found to use the other exchange's own words. */
  originatingVasp?: VaspDetails;
  beneficiaryVasp?: VaspDetails;
}): TravelRuleRecord {
  const originator = fakeCustomer(input.originator ?? "ana");
  const beneficiary = fakeCustomer(input.beneficiary ?? "lucas");
  const originatingVasp = input.originatingVasp ?? vaspDetails(input.transfer.originatingVasp);
  const beneficiaryVasp = input.beneficiaryVasp ?? vaspDetails(input.transfer.beneficiaryVasp);
  return buildRecord({
    transfer: input.transfer,
    originator: party(originator),
    originatorAccounts: [input.sourceAccount, originator.accountNumber],
    beneficiary: party(beneficiary),
    beneficiaryAccounts: [input.transfer.destination, beneficiary.accountNumber],
    originatingVasp,
    beneficiaryVasp,
  });
}

function vaspDetails(id: string): VaspDetails {
  const vasp = DEMO_EXCHANGES[id];
  if (!vasp) throw new RangeError(`There's no demo exchange "${id}".`);
  const { city: _city, ...details } = vasp;
  return details;
}

function party(customer: FakeCustomer): PartyDetails {
  const { handle: _handle, vasp: _vasp, accountNumber: _account, ...details } = customer;
  return details;
}
