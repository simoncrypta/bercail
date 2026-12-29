```mermaid
---
title: "A guard card"
---
stateDiagram-v2
  s0: asked
  s1: asked, repo opts in
  s2: card going up
  s3: ran with no card
  s4: defaults to Allow at HH:MM
  s5: waits for you
  s6: you allowed it
  s7: you denied it
  s8: you closed it
  s9: denied: nothing ran
  s10: deadline: checks again
  s11: closed: nothing ran
  s12: changed: nothing ran
  s13: defaulted to Allow
  s14: ran on your Allow
  s15: ran by default
  [*] --> s0
  [*] --> s1
  s0 --> s2: to a card
  s1 --> s3: reads private
  s2 --> s4: card up
  s2 --> s5: card up
  s4 --> s6: you Allow
  s4 --> s7: you Deny
  s4 --> s8: you Close
  s5 --> s6: you Allow
  s5 --> s7: you Deny
  s5 --> s8: you Close
  s7 --> s9: sees your Deny
  s8 --> s11: sees it closed
  s4 --> s10: deadline passes
  s4 --> s12: sees it moved
  s5 --> s12: sees it moved
  s6 --> s10: stale read
  s7 --> s10: stale read
  s10 --> s5: no safe default
  s10 --> s6: you picked first
  s10 --> s7: you picked first
  s10 --> s8: you picked first
  s10 --> s13: records default
  s10 --> s12: sees it moved
  s6 --> s14: runs it once
  s6 --> s12: last check fails
  s13 --> s15: runs it once
  s13 --> s12: last check fails
```

Arrows:
- start -> asked
- start -> asked, repo opts in
- asked -> card going up: to a card
- asked, repo opts in -> ran with no card: reads private
- card going up -> defaults to Allow at HH:MM: card up
- card going up -> waits for you: card up
- defaults to Allow at HH:MM -> you allowed it: you Allow
- defaults to Allow at HH:MM -> you denied it: you Deny
- defaults to Allow at HH:MM -> you closed it: you Close
- waits for you -> you allowed it: you Allow
- waits for you -> you denied it: you Deny
- waits for you -> you closed it: you Close
- you denied it -> denied: nothing ran: sees your Deny
- you closed it -> closed: nothing ran: sees it closed
- defaults to Allow at HH:MM -> deadline: checks again: deadline passes
- defaults to Allow at HH:MM -> changed: nothing ran: sees it moved
- waits for you -> changed: nothing ran: sees it moved
- you allowed it -> deadline: checks again: stale read
- you denied it -> deadline: checks again: stale read
- deadline: checks again -> waits for you: no safe default
- deadline: checks again -> you allowed it: you picked first
- deadline: checks again -> you denied it: you picked first
- deadline: checks again -> you closed it: you picked first
- deadline: checks again -> defaulted to Allow: records default
- deadline: checks again -> changed: nothing ran: sees it moved
- you allowed it -> ran on your Allow: runs it once
- you allowed it -> changed: nothing ran: last check fails
- defaulted to Allow -> ran by default: runs it once
- defaulted to Allow -> changed: nothing ran: last check fails
