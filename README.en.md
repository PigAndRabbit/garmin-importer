[简体中文](README.md) · **English**

# Garmin Importer

Import your activity and wellness history into **Garmin Connect Global** from Chrome or Edge. Select your original Garmin export ZIP, then start the import with one click. The extension finishes the first pass, retries explicit failures up to three times and lets you export the remaining files to a separate folder. The extension uses your existing Garmin browser session and saves progress locally.

**[Download the extension ZIP](https://github.com/PigAndRabbit/garmin-importer/raw/refs/heads/main/downloads/GarminImport.zip)** · [Garmin import page](https://connect.garmin.com/app/import-data) · [Report an issue](https://github.com/PigAndRabbit/garmin-importer/issues)

> This is an unofficial extension. Keep the original export and verify a test activity in your destination account. Garmin may restrict wellness imports based on device registration and account status. A complete transfer between regions is not guaranteed. Keep your original account while troubleshooting.

## Install

1. Extract **GarminImport.zip** into a permanent folder such as `GarminImport`. You should see `manifest.json` and seven other files directly inside it.
2. Open `chrome://extensions/` in Chrome or `edge://extensions/` in Edge. Use the desktop browser profile you normally use for Garmin Connect.
3. Enable **Developer mode**, click **Load unpacked**, and select the **folder you just extracted**. Keep it in place while the extension is installed.
4. Open the browser’s Extensions menu and select **FIT 分批导入助手 · 国际版**.

You can use the extension without Python, Node.js or an API key. The controls are in Chinese. The steps below include their on-screen labels.

## Import your first activity

1. Click **打开佳明导入页** (Open Garmin). Sign in if needed, check the destination account, and return to the extension. Keep both tabs open.
2. Leave **全部可识别记录** (All recognized records) selected. Click **选择 ZIP 或记录文件** and select the **data ZIP from Garmin**. You can also choose an extracted folder with **选择文件夹**. The scan includes subfolders.
3. Check the count and destination account. Click **一键导入 / 续传** (Import or resume) to start immediately. There is no second confirmation. **先试 1 个** (Try one) is optional and also includes retries.
4. You can use other tabs. Keep the computer awake and leave the dedicated tab alone. Only explicit failures are retried automatically. **Unconfirmed records may already be in Garmin. The extension sets them aside for review and continues with other files.**
5. Expand **查看失败和未确认清单** to inspect remaining files. Click **导出失败文件夹** (Export failures) and choose a destination. For a full report including skipped files, click **导出全部 CSV** (Export all results).

### Resume or upgrade

- **Resume** in the same browser profile with the same progress label and select the same files again. The default label is `global`.
- **Switch accounts** by choosing a new progress label. The extension does not read your account identity.
- **Upgrade** by pausing the queue and exporting the CSV. Copy all eight files from the new ZIP into the folder you originally loaded, then click **Reload** on the browser’s extensions page. Moving the folder, uninstalling the extension or clearing its data may lose progress. The CSV is a report and cannot restore the queue.
- Legacy entries without attempt counts count as one prior submission. Ambiguous outcomes and interrupted submissions are held for review. Missing historical results are left blank.

## Choose a batch size

The first pass defaults to **10 files per submission**. Choose 1, 5, 10, 25 or 50. Only one batch runs at a time, using a single Garmin tab.

- For many small files, try 25. If the page lacks multi-select support, the extension switches to individual uploads. Choose 1 for easier troubleshooting when Garmin only shows a batch summary.
- The extension separates record categories and splits batches when filenames could be confused or the combined size would exceed 16 MiB. A larger individual file can still be sent on its own.
- The three retry rounds use **50, 20 and 10** files per submission respectively, independent of the first-pass setting. Each round takes only the previous round’s explicit failures. Multi-select, category, size and filename constraints still apply. **暂停** (Pause) lets a submitted batch finish.

In an offline test with 100 small, uniquely named records of the same type, individual mode made 100 form submissions, the default made 10 and batches of 25 made 4. Actual elapsed time depends on your connection, Garmin’s processing time and rate limits.

## Supported records

| Order | Type | How the extension handles it |
| --- | --- | --- |
| 1 | Activity FIT | Reads the FIT header and File ID |
| 2 | GPX and TCX | Checks for the expected XML tags |
| 3 | Wellness FIT | Attempts an import subject to Garmin’s account and device rules |
| 4 | Other FIT | Tries files with a FIT signature after filtering known settings and workout plans. Garmin may reject them. |

The extension skips plain text, JSON and Garmin summary CSV files. A TXT file with a binary FIT signature is submitted with a `.fit` filename. The original stays unchanged. Content hashes remove identical files. Different formats of the same activity may still be submitted separately.

Stored and Deflate ZIPs are supported up to four levels deep. Limits are 16 GiB per ZIP, 24 GiB of candidate records per scan, 50 MiB per FIT and 25 MiB per GPX or TCX. Extract encrypted or split archives manually. Garmin also applies its own file size, content and data point limits.

## Retries and failed files

| Status | Behavior |
| --- | --- |
| 成功 / 已存在 | Garmin reported success or a duplicate. Future runs skip the file. |
| 等待重试 | Only explicit upload failures, rejections and per-file rate limits automatically enter the next round. Up to three retries follow the initial attempt, with minimum delays of 10, 30 and 90 seconds. |
| 待核对 | Responses that are missing, conflicting or ambiguous are held for review without automatic resubmission. |
| 重试失败 | The final attempt returned an explicit error or rejection. The file appears in the failure list. |
| 重试后仍未确认 | The final result is uncertain. The same list includes these files. Check Garmin before uploading them again. |

The extension matches filenames to page rows, including full names in tooltips, and uses regular expressions on visible messages and icon labels. **已上传** means the record already exists. **已成功上传** and **导入成功** indicate a new success. Both outcomes skip retries. The log and CSV include the matched phrase. Starting with 1.3.1, **导入完成** (Import Complete) counts as success after the page settles if it appears in a named file row or follows a single-file submission without errors. A batch heading alone does not confirm individual files. Unconfirmed files are held for review. The extension does not inspect server responses or independently verify that Garmin stored the data.

A device registration prompt pauses processing. Confirmed outcomes are saved and files blocked by registration keep their retry budget. Add and sync the device in the destination account, then resume. Upgrading preserves previously recorded outcomes.

Rate limits put the entire queue on a timer and processing resumes automatically. If a login, verification or permissions issue occurs, the dedicated tab closes or the import field cannot be found, resolve the issue and open a fresh Garmin tab from the extension before resuming.

- The extension stores attempt counts and outcomes locally by progress label and content hash. Starting again skips files that exhausted their retries. Reselect the original data after reopening the extension to restore the corresponding list.
- **导出失败文件夹** creates a new `Garmin-Failed-…` folder in the selected directory. It contains records held for review, records that exhausted their retries and a `失败清单.csv` report. The extension extracts files from nested archives, adds numbered prefixes to avoid name collisions and uses `.fit` for binary FIT records stored as TXT. File contents remain unchanged.
- Both CSV reports have separate columns for the first pass and each of the three retries, including earlier failures that later succeeded. The failure report also includes exported names and write results. Keep your original files. The extension does not store their contents in the progress database.

If you verify that a record is missing in Garmin, select only the affected files, expand **查看失败和未确认清单**, then click **补传所选待核对文件**. Only files awaiting review with retries left will be submitted after confirmation. A new ambiguous response returns the file to review.

The extension recognizes common Garmin messages in English, Simplified Chinese and Traditional Chinese. Site changes may affect detection. When reporting a problem, include your browser version, page language and a redacted error message. Keep activity files, GPS tracks, full CSV reports and account details private.

## Data and permissions

- The extension requests `storage` and runs its page script on the two configured import paths at `connect.garmin.com`. It uses Garmin’s file picker and import button. You never need to share passwords or cookies with the extension.
- Scanning, extraction and SHA-256 deduplication run locally. When you start an import, the Garmin page uploads selected records. The extension has no separate backend, analytics or remote scripts.
- Local progress includes a label, file hashes, statuses, reasons, attempt counts and retry times. The CSV includes paths and hashes. Treat it as private.

## Development

Clone the repository with Git to get the docs, tests and packaging script. Git archives exclude those files and the downloads folder. The repository root is a loadable Manifest V3 extension.

The queue and UI live in `panel.js`, the Garmin page integration in `bridge.js`, format and status detection in `common.js`, and ZIP handling in `zip.js`.

Run these commands from the repository root with Node.js 22+ and Python 3.9+. No third-party packages are required.

```sh
python3 scripts/package.py
node --test tests/import.test.cjs
python3 scripts/package.py --check
```

On Windows, if Python is available only as `python`, set `$env:PYTHON = "python"` in PowerShell before testing and use `python` for the packaging commands. The script builds `dist/GarminImport-<version>.zip` and updates the linked `downloads/GarminImport.zip`. The `--check` option verifies the published ZIP against the eight runtime files without rewriting it.

The tests use synthetic records and a simulated import page. They cover nested archives, deduplication, chunking, retries, interrupted sessions and resuming. They do not contact Garmin or verify acceptance by a real account.

### Garmin support

[Export your data](https://support.garmin.com/en-US/?faq=W1TvTPW8JZ6LfJSfK512Q8) · [Transfer between accounts](https://support.garmin.com/en-US/?faq=mZi3iyunkt3VSzheytHbz7) · [Manual upload requirements](https://support.garmin.com/en-CA/?faq=Ht3ZP52Kju075uKvqTqu99)
