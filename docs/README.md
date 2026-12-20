# Pi Math documentation

[Back to the repository](../README.md) · [First session](ONBOARDING.md) · [Command reference](USAGE.md#commands) · [Troubleshooting](USAGE.md#troubleshoot-a-proof-session)

## Choose a workflow

| Goal | Where to start | What to inspect |
| --- | --- | --- |
| Check a claim offline | [Terminal demo](../README.md#check-a-claim-in-a-terminal) | Counterexample rows and the assumptions behind the certificate |
| Search a dataset | [Three rounds in Pi](ONBOARDING.md#search-for-a-statement-in-pi) and [dataset format](DATA.md) | The original premises and [round certificate](VERIFY.md#verify-an-exported-discovery-round) |
| Write a proof | [Induction walkthrough](ONBOARDING.md#review-an-induction-proof) | Strategy, assigned claims, dependencies and final proof |
| Repair a draft | [Test and repair a lemma](USAGE.md#test-and-repair-a-lemma) | The exact quotation, evidence, revised text and objections |
| Recover a session | [Sessions and recovery](USAGE.md#sessions-and-recovery) | Target, branch and phase before resuming |
| Run a controlled comparison | [Evaluation guide](EVALUATION.md) and [fixed proof plans](PROOF-PLANS.md) | Call limits, withheld judgments, abstentions and independent grades |

**Choose the right record.** For an active proof use `/math correct` in Pi. To continue an experiment use [`evaluate:plan --from`](PROOF-PLANS.md#correct-one-lemma-in-a-saved-experiment) with a private plan report. A discovery certificate, a Pi export and a plan report have different formats and purposes.

## Models and serving

- [Choose a model](ONBOARDING.md#choose-a-model) and [configure worker roles and generation](MODELS.md).
- [Run local engines](LOCAL-MODELS.md), [connect an FM-Pochi endpoint](LOCAL-MODELS.md#fm-pochi-on-vllm) or [benchmark Pochi on Nebius](LOCAL-MODELS.md#benchmark-pochi-on-nebius).
- [Serve Marin Mochi on eight B300s](MOCHI.md), measure first-token latency and throughput, and [review answer repetition](EVALUATION.md#detect-repeated-reasoning-and-answers).
- [Estimate calls and output budgets](USAGE.md#configuration-and-budgets), [evaluate a worker](EVALUATION.md#preview-without-sending-requests) or [measure serving performance](EVALUATION.md#benchmark-serving).

## What happened in the Pochi trials

| Experiment | Main observation |
| --- | --- |
| [Three interactive sessions](ONBOARDING-VALIDATION.md#december-2026-pochi-field-test) | Workers found useful arguments but none of the sessions reached route approval. Four requests exhausted their output allowance during reasoning. |
| [Longer single-GPU geometry runs](POCHI-GEOMETRY.md) | More output room let Pochi finish a direct answer. It still assumed a key support lemma. |
| [Five-section plan on eight H200s](POCHI-PLAN-TRIAL.md#matched-searches) | Both search strategies abstained on both problems. The graph runs contained correct work according to provisional agent grading. |
| [Assisted corrections](POCHI-PLAN-TRIAL.md#assisted-follow-ups) | Reviewers accepted a flawed geometry proof. A three-point counterexample exposed the gap. The revised proof passed agent grading after further guidance. |

The trials used custom configurations. The assisted work had extra information and additional calls. [Offline replay](POCHI-PLAN-TRIAL.md#offline-replay-after-the-trial) checked supplied examples against saved drafts. Whether a fresh model will find those examples remains open.

## Development and evidence

- [Architecture and state transitions](ARCHITECTURE.md) · [Verification and CI](VERIFY.md) · [Implementation history and issues](https://github.com/hammer/pi-math/issues)
- [Paper-to-code map](RESEARCH.md) · [Replication results](REPLICATION.md) · [Demo evidence](evidence/demo.json) · [Ablation results](evidence/ablations.md) and [trajectories](evidence/ablations.json)
- Historical records include the [implementation plan](PLAN.md), [plan review](ADVERSARIAL-PLAN-REVIEW.md), [code review](ADVERSARIAL-CODE-REVIEW.md), [onboarding plan](ONBOARDING-PLAN.md) and [validation record](ONBOARDING-VALIDATION.md). Their test counts and findings refer to the versions recorded there.
