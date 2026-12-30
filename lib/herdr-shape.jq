# Ignore what changes at run time: the desks' and Shep's blocks (and older
# layouts' shared agent block), the visible view and stack child, column
# weights and the person's toast mod.
del(.toast) | walk(if type == "object" then
    del(.active)
    | if .id == "shep" or .id == "work" then del(.hidden) else . end
    # Leave malformed children in the comparison: they aren't runtime state.
    | if (.children | type) != "array" then .
      elif .id == "agent-stack" then del(.children[] | objects | select(.id | strings | . == "agent" or startswith("desk-")))
      elif .id == "shep-stack" then del(.children[] | objects | select(.id | strings | . != "shep-empty"))
      else . end
    | if (.size | type) == "object" then del(.size.weight) else . end
  else . end)
