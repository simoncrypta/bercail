# A running desk mod doesn't add a block it added before. Keep those blocks,
# the desk the app showed and the person's toast mod in the new layout.
(if $live[0] | has("toast") then .toast = $live[0].toast else . end)
| [$live[0] | .. | objects | select(.id == "agent-stack")][0] as $old
| [$old.children | arrays | .[] | objects | select(.id | strings | startswith("desk-"))] as $desks
| $old.active as $shown
| walk(if type == "object" and .id == "agent-stack" then
    .children += $desks
    | if any(.children[]; .id == $shown) then .active = $shown else . end
  else . end)
