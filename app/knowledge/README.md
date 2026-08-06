# SoftLanding evidence and mapping policy

This folder is the versioned, auditable knowledge layer for the prototype. It is deliberately a small local policy file rather than a vector database or RAG system.

## Authority order

1. Hardware and accessibility safety limits.
2. Explicit current user choices, including disabled modalities.
3. Explicit current-session negotiation feedback.
4. Saved user preferences.
5. Versioned prototype mapping priors.

Physiology never overrides an explicit user report and never supplies a discrete emotion label. Crossmodal literature motivates cautious priors but does not establish universal light, airflow, or sound prescriptions.

## Evidence strength

The citations in `evidence-base.v1.json` support construct boundaries and the decision to use weak, personalized priors. The numeric mappings are prototype engineering choices, not effects claimed by those papers. Before a confirmatory study, freeze the policy version, preregister the mappings, and validate them with the target population.

## Google Scholar verification

The evidence catalog was checked through Google Scholar on 2026-08-07. DOI or publisher links are stored with each entry so the exact source can be audited without relying on search-result ordering.
