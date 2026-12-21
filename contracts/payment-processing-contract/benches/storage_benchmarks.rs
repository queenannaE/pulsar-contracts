//! Criterion.rs benchmarks for heavy storage operations in the payment processing contract.
//!
//! Measures CPU and memory instruction costs for:
//! - `get_merchant_payment_history` with 1,000 and 10,000 payment records
//! - `cleanup_expired_payments` with 100 and 1,000 expired records
//!
//! Run locally with:
//!   cargo bench --bench storage_benchmarks
//!
//! Results are written to `target/criterion/` and can be compared against a
//! baseline using `cargo bench --bench storage_benchmarks -- --baseline <name>`.

use criterion::{criterion_group, criterion_main, BenchmarkId, Criterion, Throughput};
use payment_processing_contract::{PaymentProcessingContract, PaymentProcessingContractClient};
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::{Address, Env, String, Vec};

/// Number of payments seeded for the history benchmarks.
const HISTORY_SIZES: [u32; 2] = [1_000, 10_000];

/// Number of expired payments seeded for the cleanup benchmarks.
const CLEANUP_SIZES: [u32; 2] = [100, 1_000];

/// Build a fresh environment with the contract registered and initialized.
fn setup_env() -> (Env, PaymentProcessingContractClient<'static>, Address) {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register_contract(None, PaymentProcessingContract);
    let client = PaymentProcessingContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    client.initialize(&admin);

    (env, client, admin)
}

/// Seed `count` payment records for `merchant` with the given expiration ledger.
fn seed_payments(
    env: &Env,
    client: &PaymentProcessingContractClient,
    merchant: &Address,
    count: u32,
    expiration_ledger: u32,
) {
    let token = Address::generate(env);
    for i in 0..count {
        let payer = Address::generate(env);
        let amount = (i as i128) + 1;
        let memo = String::from_str(env, "bench");
        client.create_payment(
            merchant,
            &payer,
            &token,
            &amount,
            &memo,
            &expiration_ledger,
        );
    }
}

/// Benchmark `get_merchant_payment_history` for 1,000 and 10,000 records.
fn bench_get_merchant_payment_history(c: &mut Criterion) {
    let mut group = c.benchmark_group("get_merchant_payment_history");
    group.sample_size(10);

    for &size in &HISTORY_SIZES {
        let (env, client, _admin) = setup_env();
        let merchant = Address::generate(&env);

        // Payments are created with a far-future expiration so none are expired.
        let expiration_ledger = env.ledger().sequence().saturating_add(1_000_000);
        seed_payments(&env, &client, &merchant, size, expiration_ledger);

        group.throughput(Throughput::Elements(size as u64));
        group.bench_with_input(BenchmarkId::from_parameter(size), &size, |b, _| {
            b.iter(|| {
                let history: Vec<_> = client.get_merchant_payment_history(&merchant);
                std::hint::black_box(history);
            });
        });
    }

    group.finish();
}

/// Benchmark `cleanup_expired_payments` for 100 and 1,000 expired records.
fn bench_cleanup_expired_payments(c: &mut Criterion) {
    let mut group = c.benchmark_group("cleanup_expired_payments");
    group.sample_size(10);

    for &size in &CLEANUP_SIZES {
        let (env, client, _admin) = setup_env();
        let merchant = Address::generate(&env);

        // Seed records that are already expired relative to the current ledger.
        let current_ledger = env.ledger().sequence();
        let expired_ledger = current_ledger.saturating_sub(1);
        seed_payments(&env, &client, &merchant, size, expired_ledger);

        group.throughput(Throughput::Elements(size as u64));
        group.bench_with_input(BenchmarkId::from_parameter(size), &size, |b, _| {
            b.iter(|| {
                let removed = client.cleanup_expired_payments(&merchant);
                std::hint::black_box(removed);
            });
        });
    }

    group.finish();
}

criterion_group!(
    storage_benchmarks,
    bench_get_merchant_payment_history,
    bench_cleanup_expired_payments
);
criterion_main!(storage_benchmarks);