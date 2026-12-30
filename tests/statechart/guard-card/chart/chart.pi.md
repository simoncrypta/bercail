```mermaid
---
title: "A guard card"
---
stateDiagram-v2
  s0: asked
  s1: card going up
  s2: defaults to Allow at HH:MM
  s3: waits for you
  s4: you allowed it
  s5: you denied it
  s6: worker gone
  s7: you closed it
  s8: worker stopped
  s9: denied: nothing ran
  s10: deadline: checks again
  s11: closed: nothing ran
  s12: manual restart due
  s13: Allow lost
  s14: defaulted to Allow
  s15: bad ticket
  s16: changed: nothing ran
  s17: ran on your Allow
  s18: ran by default
  [*] --> s0
  s0 --> s1: to a card
  s1 --> s2: card up
  s1 --> s3: card up
  s2 --> s4: you Allow
  s2 --> s5: you Deny
  s2 --> s6: worker dies
  s2 --> s7: you Close
  s3 --> s4: you Allow
  s3 --> s5: you Deny
  s3 --> s6: worker dies
  s3 --> s7: you Close
  s4 --> s8: worker dies
  s5 --> s8: worker dies
  s5 --> s9: sees your Deny
  s6 --> s8: you pick or you Close
  s6 --> s12: remove clock
  s7 --> s8: worker dies
  s7 --> s11: sees it closed
  s2 --> s10: deadline passes
  s8 --> s13: sweep marks it lost
  s10 --> s6: worker dies
  s10 --> s3: no safe default
  s12 --> s8: you pick or you Close
  s12 --> s3: resume same card
  s10 --> s8: worker dies
  s10 --> s5: you picked first
  s10 --> s7: you picked first
  s10 --> s14: records default
  s12 --> s15: sweep withdraws it
  s4 --> s17: runs it once
  s14 --> s8: worker dies
  s3 --> s16: sees it moved
  s14 --> s18: runs it once
  s4 --> s16: last check fails
```

Arrows:
- start -> asked
- asked -> card going up: to a card
- card going up -> defaults to Allow at HH:MM: card up
- card going up -> waits for you: card up
- defaults to Allow at HH:MM -> you allowed it: you Allow
- defaults to Allow at HH:MM -> you denied it: you Deny
- defaults to Allow at HH:MM -> worker gone: worker dies
- defaults to Allow at HH:MM -> you closed it: you Close
- waits for you -> you allowed it: you Allow
- waits for you -> you denied it: you Deny
- waits for you -> worker gone: worker dies
- waits for you -> you closed it: you Close
- you allowed it -> worker stopped: worker dies
- you denied it -> worker stopped: worker dies
- you denied it -> denied: nothing ran: sees your Deny
- worker gone -> worker stopped: you pick or you Close
- worker gone -> manual restart due: remove clock
- you closed it -> worker stopped: worker dies
- you closed it -> closed: nothing ran: sees it closed
- defaults to Allow at HH:MM -> deadline: checks again: deadline passes
- worker stopped -> Allow lost: sweep marks it lost
- deadline: checks again -> worker gone: worker dies
- deadline: checks again -> waits for you: no safe default
- manual restart due -> worker stopped: you pick or you Close
- manual restart due -> waits for you: resume same card
- deadline: checks again -> worker stopped: worker dies
- deadline: checks again -> you denied it: you picked first
- deadline: checks again -> you closed it: you picked first
- deadline: checks again -> defaulted to Allow: records default
- manual restart due -> bad ticket: sweep withdraws it
- you allowed it -> ran on your Allow: runs it once
- defaulted to Allow -> worker stopped: worker dies
- waits for you -> changed: nothing ran: sees it moved
- defaulted to Allow -> ran by default: runs it once
- you allowed it -> changed: nothing ran: last check fails
