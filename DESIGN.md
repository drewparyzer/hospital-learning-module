# A Shift in Understanding: Design Brief

The working design for the portfolio piece, gathered from:
- **ID Portfolio Piece — Ideation Doc** (Google Drive › Applications Submissions › Instructional Design Upskilling)
- **ID Portfolio — Action Map.pdf**
- the **Instructional Design Portfolio Assets** folder

`module.json` is the playable skeleton of this brief. Every line still to be written is marked `[PLACEHOLDER: …]`.
The old feature demo (Mr. James) still plays at `?module=demo`.

## Premise

Magnus Health (fictional) is rolling out **Lingo** (fictional), an AI live-translation tool for nurses working with patients and families who don't speak English. Nurses are excited about it but anxious about two things: how to use it in practice, and how to stay compliant (ACA §1557, Title VI).

- **Audience:** nurses using Lingo with patients.
- **Constraints from Analysis:** about 50% of nurses are uncomfortable with new tech tools, and most have under an hour a week for e-learning. So the module is scenario-based, vivid, and can be completed in short chunks.
- **Model:** ADDIE, with the SME-validated Action Map as the backbone.
- **Languages:** patients speak *invented* languages, so no real language is singled out or recognizable.

## Action Map

**Business goal:** by next year, communication errors between nurses and non-English-speaking patients are down 40% and interpreter costs are down 20%.

| Action (what nurses do) | Where it's practiced |
|---|---|
| Assess if communication is routine vs. medical/complex | P1 decide, P2 decide, P3 decide |
| Make accurate tool-vs-interpreter decisions in real time | P1–P3 decide, P3 sort |
| Identify emergencies needing immediate human interpretation | Giorgi (new chest pain) |
| Recognize when cultural context makes AI translation insufficient | Fatima (Ramadan fasting and medication timing) |
| Use Lingo effectively when appropriate | P1 Lingo exchange |
| Verify the patient can interact with the technology | *(not yet placed; fits P1 before Lingo)* |
| Choose simple, clear language that translates well | P1 Lingo exchange, Create task |
| Test translation accuracy before relying on it for important info | P2 retry |
| Use back-translation to verify key messages | P1 verify |
| Read non-verbal cues that show confusion | P2 cue (sprite expressions) |
| Ask patients to demonstrate understanding, not just confirm verbally | P1 verify |
| Recognize confusion and transition to a human interpreter | P2 escalate |
| Record which method was used and any issues | P1 doc, P2 doc |

**Decision rules (from the Ideation Doc), used as the feedback logic:**
1. **Assess:** routine → consider Lingo; medical decision → human interpreter; emergency → best available plus human follow-up.
2. **Patient population:** high-risk/vulnerable → human preferred; routine scheduling → Lingo OK.
3. **Accuracy needs:** life-altering → human required; comfort/basic needs → Lingo with verification.
4. **Document and follow up:** record the method and why, assess understanding, escalate on any confusion.

## Structure: one shift, three patients

The desk is the hub between patients (`desk-0` before Elena, `desk-1` before Giorgi, `desk-2` before Fatima, `desk-end`). Background `Desk Setting (full).png` has the computer, phone, notepad and Lingo tablet. Computer: next patient + reason for admission, and clickable results for earlier patients based on what the learner chose. Notepad: running notes, starting with the general Lingo guidelines. Lingo tablet: opens the device (modes switch; interface still in development). Phone: calls Clara for advice about the next patient (only at the desk; it rings by itself on the first visit if the learner tries to leave without calling). Drew, 12/12.

**Elena (P1) flow, Drew 12/12** (`p1-scene` → `p1-open` → `p1-reply-1` → `p1-reply-iv` → `p1-reply-thanks` → `p1-eval` → `desk-1`; side paths `p1-reply-dismiss` (options return minus "You are fine") and `p1-interp` → `p1-eval` with RETRY back to `p1-scene`). Elena's answers appear in the Lingo tablet after a speech bubble pops from her mouth. `p1_result` = success | interpreter drives the evaluation text on the desk computer and in the desk history. The old P1 slides (meet, method choice, verify, documentation quiz) were removed. Each patient climbs Bloom's taxonomy:

| Beat | Bloom's level | Scenario (Ideation Doc) | Slides |
|---|---|---|---|
| Opening | Remember | Clara orients you; Lingo arrives | `intro` → desk hub `desk-0` (Clara's Lingo intro is the first phone call) |
| Elena | Understand / Apply | IV-site pain question: Lingo works, verify, document | `p1-*` |
| Giorgi | Apply / Analyze | Chest pain: Lingo flattens meaning, answers stop matching; escalate; document | `p2-*` |
| Fatima | Evaluate | Diabetes discharge + Ramadan fasting: sort Lingo vs. interpreter | `p3-*` |
| Close | Assessment (Apply–Evaluate) + Create | Clara calls as you reach the desk: Maya, a new night nurse, messages six “what if” questions on the computer (scored, one try each, feedback from Maya plus the rule). Then you type your takeaways, which Maya prints. Mirrors the notes Clara printed for you that morning. | `desk-end`, `a-1`…`a-6`, `create-task` |

Ideation Doc interaction ideas the skeleton already supports:
- Expressions that can match or clash with what's said, using the sprite set.
- Asking the patient to repeat key information back (`p1-verify`).
- Responses that don't match the question asked (`p2-reply-1` → `p2-cue`).
- AI "generated" text on the Lingo screen (typewriter element inside the phone).

## Cast and assets

| Character | Profile (Drew, 12/9) | Sprite look | Files |
|---|---|---|---|
| Clara (guide) | Charge nurse, orients you | White coat, headband | `clara-waving.png`, `Clara Standing.png` |
| **Elena Rodriguez, 45** | One day after gallbladder surgery; asks if her IV-site pain is normal. Lingo handles simple reassurance well; nurse documents. **Success case.** | Red hair, pink top | `patients/elena-*.png` |
| **Giorgi Beridze, 44** | New chest pain, alone, family on the way. Lingo flattens his description ("heart feels squeezed by a fist" → "chest pressure") and his answers stop matching the questions. Right move: call an interpreter and document why. **Escalation case.** | Bald, beard, collared shirt | `patients/giorgi-*.png` |
| **Fatima Al-Hassan, 58** | Discharge: complicated diabetes instructions, multiple meds, Ramadan fasting to plan around. Son speaks English but works nights. Nurse sorts what Lingo can handle (appointment times, pharmacy location) from what needs a human interpreter. **Judgment case.** | Black hijab | `patients/fatima-*.png` |

Each patient has six expressions: angry, confused, happy, relieved, animated, pain.

Backgrounds: Reception, Outside Hospital Room (hallway), Hospital Room, Desk (no Lingo), Desk (with Lingo tablet).
Lingo screens: Nurse→PT (blue, "Tap to Speak") and PT→Nurse (orange, "Tap to Listen").

Notes:
- `patient1/2-animated` and `-pain` came from your Downloads folder; they aren't in the Drive folder yet.
- The 18-expression sprite sheet wasn't copied, because the individual sprites cover it.

## Possible opening hook

From iCloud Notes, 4/29/26 (the same day the assets were made):
- Title: "Can you successfully bridge the language gap with AI-driven translation technologies?"
- Body: "Your hospital is rolling out a new AI-driven translation tool."

## Accessibility notes

- The 22 slides that advance on their own (the three room entrances, and the Lingo slides after each line the learner picks) are exempt from WCAG 2.2.1 (Timing Adjustable): the entrances have no text, and the Lingo slides show only the line the learner just chose, while the language-support badge also appears on the untimed reply slides. Nothing a learner needs is lost if a slide moves on. Each carries `"autoAdvanceOk"` with its reason (Drew, 12/26).

## Open questions for Drew

1. ~~The Create task~~ settled 12/23: takeaways typed for Maya on the desk computer.
2. **Audio** for the invented languages: source and format.
3. **Elena's Lingo flow:** the skeleton has her ask first (Patient→Nurse screen) and then has you reassure her (Nurse→Patient). Swap the order if you'd rather the nurse speak first.
