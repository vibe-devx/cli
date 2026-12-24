# Changelog

## Unreleased

- `kli pull` into a pulled folder removes the files that were deleted in the project, so the next `kli push` no longer
  brings them back. Only a file that an earlier pull wrote and that you have not changed since is removed; one you changed
  or added is kept and named, and an ignored file is kept. What kli wrote is recorded in `.kliezer/files.json`. A folder an
  older version pulled has no record: nothing is removed there on the first pull, and kli says so.
