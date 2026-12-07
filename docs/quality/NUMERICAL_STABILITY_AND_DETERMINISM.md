# Numerical Stability and Determinism

Version: 1.0.0
Scope: Transversal quality requirements for MAGIS.

## 1. Numerical Stability

Every numerical algorithm MUST define and test its behavior for:

- Zero, including division by zero and degenerate inputs.
- Positive and negative Infinity.
- NaN and invalid numerical results.
- Very large values and overflow.
- Very small values and underflow.
- Floating-point rounding and accumulated numerical error.
- Boundary conditions and values close to decision thresholds.

### 1.1 Finite-value validation

Algorithms MUST explicitly validate numerical inputs and outputs.

Use Number.isFinite() when the domain requires finite values.
Do not silently convert invalid values into valid-looking results.

### 1.2 Comparison tolerances

Floating-point comparisons MUST define explicit tolerances when
approximate equality is mathematically appropriate.

Combined absolute and relative tolerance:

|a - b| <= epsilon_absolute
          + epsilon_relative * max(|a|, |b|)

Tolerance values MUST be justified by the algorithm's domain,
scale, precision requirements and error propagation.

Exact equality MUST remain in use where the domain requires it,
including discrete identifiers, integer states and exact accounting units.

### 1.3 Rounding

Each algorithm MUST document:

- Whether rounding is required.
- The rounding mode.
- The precision and unit.
- Whether rounding occurs at intermediate or final stages.

Intermediate rounding MUST NOT be introduced without justification.

## 2. Determinism

For identical inputs and identical declared execution conditions,
an algorithm MUST produce identical outputs.

Requirements:

- Explicit seeds for pseudo-random algorithms.
- Stable ordering where order is not semantically meaningful.
- No uncontrolled dependence on timestamps or runtime-generated IDs.
- Explicit handling of environment-dependent inputs.
- Stable serialization for reproducible artifacts.
- Documented dependency and algorithm versions where relevant.

A fixed seed alone does not guarantee determinism.

## 3. Required Tests

Every numerical algorithm MUST include applicable tests for:

- Zero and boundary values.
- NaN and Infinity.
- Overflow and underflow.
- Floating-point precision.
- Rounding behavior.
- Repeated execution with identical inputs.
- Reordered inputs where order is not semantically meaningful.
- Fixed-seed behavior where randomness is used.

Tests MUST assert expected behavior, not merely that execution does not throw.

## 4. Acceptance Criteria

An algorithm is not accepted until:

1. Its numerical domain and valid input range are documented.
2. Its invalid-input behavior is explicit.
3. Its tolerances and rounding rules are justified.
4. Applicable numerical edge cases pass.
5. Determinism tests pass under declared conditions.
6. No silent numerical corruption is known.

## 5. Evidence and Limitations

A passing test demonstrates behavior only for the tested cases.

It does not prove mathematical correctness for every possible input,
absence of all floating-point errors, or determinism across every
runtime and hardware environment.

Each result MUST distinguish tested evidence from unverified assumptions.

## 6. Current Implementation Status

- Topological graph generation: byte-for-byte reproducibility verified
  in two consecutive executions after removing generated_at.
- Numerical stability across MAGIS algorithms: pending implementation
  and algorithm-specific tests.
- Determinism across all MAGIS algorithms: pending implementation
  and algorithm-specific tests.

## 7. Release Readiness

A MAGIS release MUST pass all applicable operational acceptance gates.

### 7.1 Clean installation and build

In a clean repository clone:

- pnpm install MUST complete successfully.
- pnpm build MUST complete successfully.
- pnpm test MUST complete successfully.

Evidence MUST identify the commit and runtime versions.

### 7.2 Continuous Integration

GitHub Actions MUST execute the same installation,
build and test commands.

The workflow MUST complete successfully for the release commit.

### 7.3 Secret detection

Gitleaks MUST scan the repository.

Acceptance requires no confirmed secrets in tracked source,
configuration, history or release artifacts.

Findings MUST be reviewed; suppressions require documented justification.

### 7.4 Production registration and credit consumption

On the deployed Vercel application, an end-to-end test MUST demonstrate:

1. A new user can register.
2. The user can access an authorized module.
3. The module executes successfully.
4. The corresponding credit debit is recorded.
5. The ledger balance and operation reference are consistent.

Use an isolated test account and controlled test data.

### 7.5 Gemini failure and refund

A deliberate provider failure MUST be tested.

Acceptance requires:

- The operation reaches a definitive failed state.
- The corresponding credit refund is recorded.
- The refund is applied exactly once.
- The ledger balance is correct.
- The operation and refund can be traced to the same operation_id.

A timeout or lost provider response MUST NOT automatically be
classified as a definitive failure.

Uncertain provider outcomes require reconciliation before refund.

### 7.6 Stripe test-mode webhook

An end-to-end Stripe test-mode transaction MUST demonstrate:

1. A test payment is completed.
2. Stripe sends the webhook.
3. The webhook signature is verified.
4. The event is processed successfully.
5. Credits are granted exactly once.
6. Duplicate webhook delivery does not duplicate credits.
7. The transaction and credit ledger remain traceable.

No real payment is required for this acceptance test.

### 7.7 Release decision

Release readiness requires evidence for every applicable gate.

A local build or passing unit tests alone do not establish
production readiness.

Missing evidence MUST be marked as pending or unverified,
never as passed.
