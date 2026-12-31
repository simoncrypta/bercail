#!/usr/bin/env bash
# The chart follows one job. Bug paths and lane checks need every job's steps.
case "$1" in
  bug-* | lane*) echo view-all.mjs ;;
  *) echo view.mjs ;;
esac
