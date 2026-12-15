# A ten-minute demo with the sample municipality

The sample pack (`packs/demo-municipal`) is a filled-in team installation for a fictional
municipality, "Wadi Al Noor Municipality / بلدية وادي النور". All names, records and documents in it
are invented. The built-in **Sullam Demo** model works offline, so the tour needs no API key:

```bash
SULLAM_PACK_DIR=packs/demo-municipal npm start
```

A data folder keeps the pack it was first started with, so use a new `SULLAM_DATA_DIR` to switch.

## Sample people

| Persona | Role |
|---|---|
| Aisha | Administrator |
| Khalid | Section head, owner of the Licensing desk |
| Noura | Licensing officer (works in Arabic) |
| Sara | Owner of the Citizen Inquiries desk |
| Yousef | Owner of the Investment desk |
| Omar | Auditor (read-only ledger access) |

## The tour

This walk-through uses the optional municipal sample (`SULLAM_PACK_DIR=packs/demo-municipal`). It
shows a filled-in team installation; none of it is needed to use Sullam, and a personal or empty
installation shows the same Home, Memory, Skills and Library without it (one person finds workflows
in Sullam's details, opened from its name at the top of its conversation).

1. **Noura → Home.** Before anyone asks, the "Sullam noticed" briefing is waiting. Sullam drafted
   the missing-site-plan letter for TL-2026-0425 and the expired-certificate letter for
   TL-2026-0415 by itself, in English and Arabic, and is holding both unsent. It asks before
   sending the final reminder for TL-2026-0389, and mentions the lease ending on TL-2026-0413 for
   information only. The heartbeat line says how much it looked at and what it kept quiet about,
   with reasons (TL-2026-0426 is an amendment that does not change the premises, so Policy 3.4
   needs no site plan). Press **Edit** on the 0415 letter, add a sentence and approve the edited
   letter: exactly that text goes to the outbox, and the record and Ledger say who changed it.
   Click a rule link ("Trade Licence Policy v3.0, Section 7.2"): the whole policy opens beside the
   briefing at that section, highlighted. Click the Sullam orb on the left
   rail to open its panel: what it is working on today, its next rounds, what it may do, and what it has
   learnt.
2. **Khalid → Home → the chat box.** Type "/" for skills ("/policy fee waivers for seniors"),
   "@" to mention a record, document, desk or colleague, and "+" for files and photos, the
   Library, skills, the desk, and (under More) a link, a screenshot, a desk task or a workflow.
   The picker on the right chooses the model, then that model's own thinking levels (for example
   Claude's effort levels or GPT's reasoning levels). Ask or Work sets whether Sullam only answers
   or may also prepare changes for approval. In the conversation, "⋯" renames, pins, copies,
   archives or turns it into a workflow. ⌘\ folds the sidebar away.
3. **Aisha → Admin → Proactivity.** Choose Off, Suggest or Autonomous; the installation's ceiling
   is shown and cannot be exceeded. Each watch shows its mode, autonomy and last round, and can be
   dry-run. Khalid waved away the renewal-spike alert three times, so Sullam suggests raising its
   threshold from 1.5× to 2×; Aisha applies it with one click. The cap ("sending always needs a
   person") cannot be raised from the screen. Switching to Off asks for confirmation; Home then
   shows "Proactive help is off" with a Turn on button.
4. **Khalid → Desks → Licensing.** Run "Renewal decisions". Watch the live job panel: it shows the
   steps, the sources it reads and the agent's progress. Fourteen renewals arrive in Reviews.
5. **Reviews.** Accept the routine ones in bulk. TL-2026-0408 stays open because it needs a
   section-head decision.
6. **Train.** Lesson L-1 ("seniors' fee waivers must cite Section 4.2") came from an officer's
   edit. Test it against past cases, approve it (Khalid, then Aisha), then run the canary. It
   goes live.
7. **Ladder.** The task now meets its gates. Khalid moves it from Suggest to Draft with one click.
   Trying to move it to Act is refused: "Client policy: no autonomous sends in 2026".
8. **Noura, in Arabic.** Ask in chat: "Draft a decision for TL-2026-0411". Then say "send it". Sullam
   asks which language to use, then asks Khalid to approve the send.
9. **Khalid approves** from Home or Activity. The letter goes to the outbox.
10. **Workflows and sign-offs.** Khalid's Needs you also holds two fee-waiver sign-offs, each with
    "Due in…". On TL-2026-0412 the card shows the reason, fee, age and kind, a time bar that turns
    amber then red, and Approve or Decline (declining needs a reason). Approving adds the note and
    tells Noura. TL-2026-0410 is over AED 5,000, so after Khalid it moves to Mariam, the Director.
    In **Workflows → New**, the example "Fee waiver → sign-off → escalate" turns one sentence into
    the same workflow. A sign-off that runs late goes to the escalation contact; it is never
    approved by the clock, and "Skip the wait" cannot pass it.
11. **Attachments.** In a new chat, press **+** (or drag a file onto the window, or paste a
   screenshot) and add a spreadsheet, a site-visit note and a link. Ask a question: the answer
   cites the exact row or paragraph, and "Open the exact place" jumps there. Keep a useful file
   with **Add to the Library**.
12. **Scans and recordings.** Noura asks about TL-2026-0416. The answer cites the scanned site
    inspection notice and the inspector's voice note. Both were read on this server (text
    recognition for the scan, speech-to-text for the recording) and are marked "machine-read",
    with the engine and how sure it was. The voice note opens with a player and a timed transcript.
    In **Admin → Reading files**, Aisha picks the engines and uses **Try a file** on any scan or
    recording.
13. **Other AI and other agents.** In **Admin → Models → Connect a model**, choose **Any HTTP model
    API** and the "In-house gateway" example: the request body is a template, so a model server
    with its own format works without code. In **Admin → Outside agents**, the sample "Letter
    checker" runs on this server. On the Licensing desk, Noura asks "Draft a decision for
    TL-2026-0416 and ask the letter checker to check it": Sullam drafts, hands the letter over, and
    when the checker asks to save its report, Noura is asked first.
14. **Omar → Ledger.** Every step above is there, with who did it and why, and the chain verifies.
15. **In the desktop app (team only, not part of a client demo).** Open Sullam.app and choose **On
    this computer**. Press ⌘, for **My AI accounts**: "Continue with ChatGPT" sits next to Claude, Grok and Gemini, and the tools
    already signed in on this Mac (Codex, Claude Code, Grok Build) appear with a **Use it**
    button. ⌘1 to ⌘7 move between sections, and the Dock badge shows what needs you.
