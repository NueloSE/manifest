// A Travel Rule record as people read it: who sends, who receives, through
// which exchanges, and what moves. Only types come from @manifest/sdk, so the
// consoles don't ship the SDK to the browser.

import type {
  GeographicAddress,
  NationalIdentification,
  NationalIdentifierType,
  Person,
  TravelRuleRecord,
} from "@manifest/sdk";
import type { ReactNode } from "react";
import { formatAssetAmount } from "@/lib/format";
import { isTokenAsset } from "@/lib/transfer";
import { Address } from "./address";

const TESTNET = "Test SDF Network ; September 2015";

const ID_TYPES: Record<NationalIdentifierType, string> = {
  IDCD: "National ID card",
  CCPT: "Passport",
  TXID: "Tax ID",
  LEIX: "LEI",
  RAID: "Registration number",
  MISC: "ID",
};

// A fixed locale and time zone, so the server and the browser render the same text.
const REGIONS = new Intl.DisplayNames(["en"], { type: "region" });
const BIRTH_DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** A person's or an exchange's name, as the record gives it. */
export function personName(person: Person | undefined): string {
  if (!person) return "Unknown";
  if ("legalPerson" in person) return person.legalPerson.name.nameIdentifier[0]?.legalPersonName ?? "Unknown";
  const name = person.naturalPerson.name.nameIdentifier[0];
  return name ? `${name.secondaryIdentifier} ${name.primaryIdentifier}` : "Unknown";
}

/** The four names a record carries, for headings. */
export function recordNames(record: TravelRuleRecord) {
  const { ivms101 } = record;
  return {
    originator: personName(ivms101.originator.originatorPersons[0]),
    beneficiary: personName(ivms101.beneficiary.beneficiaryPersons[0]),
    originatingVasp: personName(ivms101.originatingVASP.originatingVASP),
    beneficiaryVasp: personName(ivms101.beneficiaryVASP.beneficiaryVASP),
  };
}

export function RecordDetails({ record }: { record: TravelRuleRecord }) {
  const { ivms101, transfer } = record;
  const [code, issuer] = transfer.asset.split(":");
  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-5 sm:grid-cols-2">
        <Party
          title="Originator"
          person={ivms101.originator.originatorPersons[0]}
          accounts={ivms101.originator.accountNumber}
        />
        <Party
          title="Beneficiary"
          person={ivms101.beneficiary.beneficiaryPersons[0]}
          accounts={ivms101.beneficiary.accountNumber}
        />
        <Party title="Sending exchange" person={ivms101.originatingVASP.originatingVASP} />
        <Party title="Receiving exchange" person={ivms101.beneficiaryVASP.beneficiaryVASP} />
      </div>
      <section className="flex flex-col gap-2">
        <h4 className="text-sm font-medium">Transfer</h4>
        <dl className="flex flex-col gap-2 text-sm">
          <Field term="Amount">
            <span className="tabular-nums">{formatAssetAmount(transfer.amount, code ?? transfer.asset)}</span>
          </Field>
          {issuer &&
            (isTokenAsset(transfer.asset) ? (
              <Field term="Token contract">
                <Address value={issuer} kind="contract" label={`${code} token contract`} />
              </Field>
            ) : (
              <Field term="Issuer">
                <Address value={issuer} label={`${code} issuer`} />
              </Field>
            ))}
          <Field term="Pays">
            <Address value={transfer.destination} label="destination account" />
          </Field>
          <Field term="Transfer ID">
            <span className="font-mono break-all tabular-nums">{transfer.transferId}</span>
          </Field>
          <Field term="Exchanges">
            <span className="font-mono">
              {transfer.originatingVasp} → {transfer.beneficiaryVasp}
            </span>
          </Field>
          <Field term="Network">{transfer.network === TESTNET ? "Stellar testnet" : transfer.network}</Field>
          <Field term="Format">
            <span className="font-mono break-all">{record.format}</span>
          </Field>
        </dl>
      </section>
    </div>
  );
}

function Party({ title, person, accounts }: { title: string; person: Person | undefined; accounts?: string[] }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h4 className="text-sm font-medium">{title}</h4>
      <dl className="flex flex-col gap-2 text-sm">
        <Field term="Name">{personName(person)}</Field>
        {person && "naturalPerson" in person && (
          <>
            {person.naturalPerson.geographicAddress?.[0] && (
              <Field term="Address">{addressText(person.naturalPerson.geographicAddress[0])}</Field>
            )}
            {person.naturalPerson.nationalIdentification && (
              <Field term="ID">{idText(person.naturalPerson.nationalIdentification)}</Field>
            )}
            {person.naturalPerson.customerIdentification && (
              <Field term="Customer no.">
                <span className="font-mono">{person.naturalPerson.customerIdentification}</span>
              </Field>
            )}
            {person.naturalPerson.dateAndPlaceOfBirth && (
              <Field term="Born">
                {birthDate(person.naturalPerson.dateAndPlaceOfBirth.dateOfBirth)} in{" "}
                {person.naturalPerson.dateAndPlaceOfBirth.placeOfBirth}
              </Field>
            )}
          </>
        )}
        {person && "legalPerson" in person && (
          <>
            {person.legalPerson.nationalIdentification && (
              <Field term="ID">{idText(person.legalPerson.nationalIdentification)}</Field>
            )}
            {person.legalPerson.countryOfRegistration && (
              <Field term="Registered">{countryName(person.legalPerson.countryOfRegistration)}</Field>
            )}
          </>
        )}
        {accounts && accounts.length > 0 && (
          <Field term="Accounts">
            <ul className="flex flex-col">
              {accounts.map((account) => (
                <li key={account} className="min-w-0">
                  {/^G[A-Z2-7]{55}$/.test(account) ? (
                    <Address value={account} label="Stellar account" />
                  ) : (
                    <span className="font-mono break-all">{account}</span>
                  )}
                </li>
              ))}
            </ul>
          </Field>
        )}
      </dl>
    </section>
  );
}

function Field({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="label-caps text-muted-foreground">{term}</dt>
      <dd className="min-w-0 text-pretty break-words">{children}</dd>
    </div>
  );
}

function countryName(code: string): string {
  try {
    return REGIONS.of(code) ?? code;
  } catch {
    return code;
  }
}

function addressText(address: GeographicAddress): string {
  return [
    `${address.streetName} ${address.buildingNumber}`,
    `${address.postcode} ${address.townName}`,
    address.countrySubDivision,
    countryName(address.country),
  ]
    .filter(Boolean)
    .join(", ");
}

function idText(id: NationalIdentification): ReactNode {
  // In Brazil, a tax ID is a CPF for a person and a CNPJ for a company.
  const brazilianTaxId = id.nationalIdentifierType === "TXID" && id.countryOfIssue === "BR";
  const digits = id.nationalIdentifier.replace(/\D/g, "").length;
  const kind = brazilianTaxId ? (digits === 14 ? "CNPJ" : "CPF") : ID_TYPES[id.nationalIdentifierType];
  return (
    <>
      {kind} <span className="font-mono break-all">{id.nationalIdentifier}</span>
      {id.countryOfIssue && <span className="text-muted-foreground">, issued in {countryName(id.countryOfIssue)}</span>}
    </>
  );
}

function birthDate(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? date : BIRTH_DATE.format(parsed);
}
