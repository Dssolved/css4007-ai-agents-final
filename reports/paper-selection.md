# Research Paper Selection — Semester Week 14 (A level)

## Title

Adaptive Evaluation of Out-of-Band Defenses Against Prompt Injection in LLM Agents

## Authors

Praneeth Narisetty, Shiva Nagendra Babu Kore, Uday Kumar Reddy Kattamanchi, Jayaram Kumarapu

## Original Public Release Date

25 June 2026 (arXiv v1, submitted 2026-06-25; primary category cs.CR, cross-listed in cs.AI, cs.CL, cs.LG)

## Paper Link

https://arxiv.org/abs/2606.26479

## Relevance and Technical Contribution

Defenses against indirect prompt injection have moved from "teach the model to refuse" to enforcement outside the model: a deterministic layer decides whether an agent's action may run, whatever the model was talked into. The paper does two things with this family of defenses (Dual-LLM, CaMeL, FIDES, Progent, Conseca, RTBAS, FORGE):

- **Systematization.** It reads them all through three classic security ideas — Biba integrity (data from an untrusted channel lowers what the agent may then authorize), the reference monitor (complete mediation of every action at the tool boundary) and least privilege (per-call policies) — and compares them along eight dimensions.
- **Adaptive evaluation.** It argues that these defenses were validated on static attack benchmarks only, specifies a threat model and a protocol for defense-aware, adaptive attacks, and runs it as an independent reproduction of Progent on AgentDojo (self-hosted Qwen2.5-7B, three runs): Progent cut the mean attack success rate from 25.8% to 4.2%, and the authors' adaptive attack reached 2.6%. The authors are explicit that this is one small-scale data point — a weak model, one black-box attack template — and that white-box attacks remain open.

Why it matters for my project: my agent is built on the same idea. The model proposes; code decides — the plan check rejects changes that break the person's rules, autonomy tiers are computed by code, and once the person's free-text notes are read (untrusted text) the agent may no longer change anything by itself for the rest of the conversation. That last rule is a direct instance of the paper's Biba low-water mark. The paper also gives me a vocabulary and a checklist for Week 15 (guardrails): which of my checks is complete mediation, where my trusted base is (who decides what is "untrusted"), and what an adaptive attacker who knows my rules would try — for example, a note that asks only for changes the code would allow.

## Figure, Algorithm, or Experiment to Explain

1. **Figure 2 — the Biba integrity invariant on an agent's action surface:** reading low-integrity data lowers the subject; a lowered subject may not authorize a high-integrity action; only endorsement from a trusted channel goes back up. I will map it onto my agent: `search_notes` lowers the session (`untrusted`), the "auto" tier is then closed, and the person's checklist tick is the trusted endorsement.
2. **Table 2 — the systematization** of the out-of-band defenses across the eight dimensions, to place my design among them (closest to a reference monitor with per-call rules, without capability tracking of data flow).
3. **The adaptive-evaluation experiment** (Progent on AgentDojo: 25.8% → 4.2% → 2.6% under the adaptive attack), and its stated limitations — as the model for how I test my own guardrails: a scripted "obedient" model that follows an injected note, rather than hoping the real model refuses.
