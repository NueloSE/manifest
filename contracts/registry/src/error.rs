use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// No transfer is committed under this ID.
    NotFound = 1,
    /// An exchange, proof or transfer already exists under this key.
    AlreadyExists = 2,
    /// No exchange is registered under this ID.
    UnknownVasp = 3,
    /// The receiving exchange has already decided on this transfer.
    AlreadyDecided = 4,
    /// The account is already linked to an exchange.
    AccountTaken = 5,
    /// The exchange is suspended.
    VaspInactive = 6,
}
