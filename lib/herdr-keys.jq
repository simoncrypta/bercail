# A key as Herdr reads it (gpui Keystroke::parse): modifiers in any order and case.
def chord: [scan("\\S+")] | map(
    (if endswith("-") then [(.[:-1] | split("-") | map(select(. != ""))), "-"]
     else split("-") | [.[:-1], .[-1]] end) as [$mods, $key]
    | ($mods | map(ascii_downcase | if . == "secondary" then (if $mac then "cmd" else "ctrl" end)
        elif . == "super" or . == "win" then "cmd" else . end)) as $m
    | if ($key | test("^[A-Z]$")) then ($m + ["shift"] | unique) + [$key | ascii_downcase]
      else ($m | unique) + [$key | ascii_downcase] end
    | join("-")) | join(" ");
# Never add a key under another spelling or over the start of a sequence.
# Terminal takes precedence, so check every other section for its keys too.
def clash($chords): . as $c | any($chords[]; . == $c or startswith($c + " "));

# Update keys still as shipped. Keep edits and removals unless a removed
# key gets a new action. Restore a missing layout:bercail section whole.
$new[0] as $new | $old[0] as $old
| . as $file
| reduce ($new | keys_unsorted[]) as $s (.;
  $new[$s] as $n | ($old[$s] // {}) as $o
  | if $s == $layout and .[$s] == null then .[$s] = $n
    elif .[$s] == null and ($old | has($s)) then .
    else
      (.[$s] // {}) as $mine
      | ([$mine | keys[] | chord]
        + if $s != "terminal" then [] else [$file, $new | to_entries[] | select(.key != $s) | .value | objects | keys[] | chord] end) as $taken
      | (reduce (($n + $o + $mine) | keys_unsorted[]) as $k ({};
          if ($mine | has($k)) then
            if ($o | has($k)) and $mine[$k] == $o[$k] then
              if ($n | has($k)) then .[$k] = $n[$k] else . end
            else .[$k] = $mine[$k] end
          elif ($n | has($k)) and (($o | has($k) | not) or $o[$k] != $n[$k]) and ($k | chord | clash($taken) | not) then
            .[$k] = $n[$k]
          else . end)) as $merged
      | if .[$s] == null and $merged == {} then . else .[$s] = $merged end
    end)
