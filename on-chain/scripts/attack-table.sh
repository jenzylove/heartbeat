#!/bin/sh
# Print the attack table with the result of each attack's tests, read from
# `aiken check` JSON output. Exits non zero when a test is missing or failed.
# Usage: attack-table.sh <check.json> <attacks.tsv>
set -eu
results=$1
table=$2

awk -v results="$results" -F'\t' '
BEGIN {
  # Read "title" and "status" pairs from the JSON report.
  while ((getline line < results) > 0) {
    if (line ~ /"title":/) { t = line; sub(/.*"title": *"/, "", t); sub(/".*/, "", t) }
    if (line ~ /"status":/ && t != "") { s = line; sub(/.*"status": *"/, "", s); sub(/".*/, "", s); status[t] = s; t = "" }
  }
  bad = 0
  printf "\n  Attack table (spec/heartbeat.md section 9)\n\n"
  printf "  %-4s %-56s %s\n", "", "Attack", "Stopped by"
}
/^#/ || NF < 3 { next }
{
  n = split($2, tests, ",")
  ok = 1
  missing = ""
  for (i = 1; i <= n; i++) {
    if (!(tests[i] in status)) { ok = 0; missing = missing " " tests[i] " (missing)" }
    else if (status[tests[i]] != "pass") { ok = 0; missing = missing " " tests[i] " (failed)" }
  }
  mark = ok ? "ok" : "FAIL"
  if (!ok) bad++
  printf "  %-4s %-56s %s\n", mark, $1, $3
  if (!ok) printf "       %s\n", missing
  rows++
}
END {
  printf "\n  %d attacks, %d refused as expected by %s\n\n", rows, rows - bad, "on-chain/lib/heartbeat/tests"
  exit bad > 0 ? 1 : 0
}
' "$table"
