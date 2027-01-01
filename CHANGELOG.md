# Changelog

## 0.2.0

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
- `kli push` names the files it leaves out that hold changes of yours: the nine that are the template's own (the ones under
  `src/api/` and, new in the list, `src/components/AiNotice.jsx`, `src/components/PrivacyLink.jsx` and
  `scripts/{notices,licence-texts,routes}.js`), and any other file of a pull or an earlier push that it leaves
  out (`.env`, or one that `.gitignore` names). Your edit to the five new ones was sent before and lost without a word; it
  now stays in your folder, and the next `kli pull` stops and names it.
- The typed client (`@kliezer/cli/sdk`) has `publishStaging` and `promote`, and a project says whether it has a staging
  site (`staging`).
