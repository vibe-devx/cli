# Changelog

## Unreleased

- `kli pull` into a pulled folder removes the files that were deleted in the project, so the next `kli push` no longer
  brings them back. Only a file that an earlier pull wrote and that you have not changed since is removed; one you changed
  or added is kept and named, and a file that push leaves out (an ignored one) is kept. What kli wrote is recorded in `.kliezer/files.json`. A folder an
  older version pulled has no record: nothing is removed there on the first pull, and kli says so.
- `kli pull` no longer writes over files you changed: it changes nothing, lists them and stops. `--force` writes over them
  and names them, also a file of yours where the project now has a folder.
  In a folder an older version pulled, every file that differs from the project's is listed, as kli cannot tell whether you
  changed it. A script that pulls into a folder with changes and wants the old behaviour now needs `--force`.
- `kli pull` and `kli dev <project>` work for a project with files attached in chat; an image or a PDF stopped them. The
  attachments stay online: a pull does not write `attachments/`, says so, and leaves such a folder of yours as it is. The
  same goes for `.packages/`, the editor's own record of added packages. `kli push` sends neither, and the project keeps
  its own.
