use soroban_sdk::contracterror;

/// Why the token refused a call. Callers see `Error(Contract, #n)`.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// An amount below zero.
    NegativeAmount = 1,
    /// The account holds less than the amount.
    InsufficientBalance = 2,
    /// The spender may move less than the amount.
    InsufficientAllowance = 3,
    /// An allowance that would end before the current ledger.
    PastExpiration = 4,
    /// A payment from one exchange to another that names no transfer. Pay
    /// the receiving exchange's muxed address, with the transfer ID as its ID.
    NoTransferId = 5,
    /// The registry doesn't show the transfer as accepted: there's no such
    /// transfer, or the receiving exchange hasn't accepted it, or it rejected it.
    NotCleared = 6,
    /// The registry's transfer is between other exchanges than this payment.
    WrongExchanges = 7,
    /// The transfer was already paid in this token.
    AlreadyPaid = 8,
}
