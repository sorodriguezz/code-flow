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
        let mut source = self.accounts[from].lock().unwrap();
        let mut target = self.accounts[to].lock().unwrap();
        if *source < amount {
            return Err(TransferError::Insufficient);
        }
        *source -= amount;
        *target += amount;
        Ok(())
    }

    pub fn total(&self) -> i64 {
        self.accounts.iter().map(|a| *a.lock().unwrap()).sum()
    }
}
