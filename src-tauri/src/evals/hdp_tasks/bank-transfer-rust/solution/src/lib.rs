use std::sync::Mutex;

#[derive(Debug, PartialEq)]
pub enum TransferError {
    Insufficient,
    NoSuchAccount,
}

pub struct Bank {
    accounts: Vec<Mutex<i64>>,
}

impl Bank {
    pub fn new(balances: &[i64]) -> Bank {
        Bank { accounts: balances.iter().map(|b| Mutex::new(*b)).collect() }
    }

    pub fn balance(&self, index: usize) -> Option<i64> {
        self.accounts.get(index).map(|a| *a.lock().unwrap())
    }

    pub fn transfer(&self, from: usize, to: usize, amount: i64) -> Result<(), TransferError> {
        if from >= self.accounts.len() || to >= self.accounts.len() {
            return Err(TransferError::NoSuchAccount);
        }
        if from == to {
            return Ok(());
        }
        // Always lock in index order so opposite transfers cannot deadlock.
        let (first, second) = if from < to { (from, to) } else { (to, from) };
        let mut low = self.accounts[first].lock().unwrap();
        let mut high = self.accounts[second].lock().unwrap();
        let (source, target) = if from < to { (&mut *low, &mut *high) } else { (&mut *high, &mut *low) };
        if *source < amount {
            return Err(TransferError::Insufficient);
        }
        *source -= amount;
        *target += amount;
        Ok(())
    }

    pub fn total(&self) -> i64 {
        // Hold every lock (in index order) so the sum is one instant.
        let guards: Vec<_> = self.accounts.iter().map(|a| a.lock().unwrap()).collect();
        guards.iter().map(|g| **g).sum()
    }
}
