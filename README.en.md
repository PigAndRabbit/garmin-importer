[简体中文](README.md) · **English**

# Garmin Importer

Import your activity and wellness history into **Garmin Connect Global** from Chrome or Edge. Select your original Garmin export ZIP, try one activity, then import the rest in batches. The extension uses your existing Garmin browser session and saves progress locally.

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
3. Check the scan counts and click **先试 1 个** (Try one). In a separate tab, verify the date, activity type and details in Garmin Connect.
4. Click **批量导入 / 续传** (Import or resume). You can use other tabs. Keep the computer awake and leave the dedicated import tab alone.
5. Click **导出 CSV** (Export CSV) and review skipped, rejected and uncertain files.

### Resume or upgrade

- **Resume** in the same browser profile with the same progress label and select the same files again. The default label is `global`.
- **Switch accounts** by choosing a new progress label. The extension does not read your account identity.
- **Upgrade** by pausing the queue and exporting the CSV. Copy all eight files from the new ZIP into the folder you originally loaded, then click **Reload** on the browser’s extensions page. Moving the folder, uninstalling the extension or clearing its data may lose progress. The CSV is a report and cannot restore the queue.

## Choose a batch size

The default is **10 files per submission**. Choose 1, 5, 10, 25 or 50. Only one batch runs at a time, using a single Garmin tab.

- For many small files, try 25. If the page lacks multi-select support, the extension switches to individual uploads. Choose 1 for easier troubleshooting when Garmin only shows a batch summary.
- The extension separates record categories and splits batches when filenames could be confused or the combined size would exceed 16 MiB. A larger individual file can still be sent on its own.
- Only explicit transient failures are retried individually. If the result is ambiguous, check the affected files in Garmin. **暂停** (Pause) lets a submitted batch finish.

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

## Troubleshooting

| Status in the extension | What to do |
| --- | --- |
| 成功 / 已存在 | Garmin reported success or a duplicate. Resume skips the file. |
| 等待重试 | Up to three retries after 10, 30 and 90 seconds. Rate limits use 60, 120 and 300 seconds. |
| 网页已完成，待核对 | The page reported completion without confirming the individual record. The queue continues. Verify the record in Garmin. |
| 待核对 / 意外中断 | The outcome is uncertain. Check the record by date before resending. |
| 被拒绝 | Check the file format, size and device registration. |

To retry records you have confirmed are missing, select only those files and check **仅重发已人工核实缺失的待核对 / 被拒绝项**. If the session expires, the upload field is missing or a verification prompt appears, resolve it manually, then open a new Garmin tab from the extension.

The extension recognizes common Garmin messages in English, Simplified Chinese and Traditional Chinese. Site changes may affect detection. When reporting a problem, include your browser version, page language and a redacted error message. Keep activity files, GPS tracks, full CSV reports and account details private.

## Data and permissions

- The extension requests `storage` and runs its page script on the two configured import paths at `connect.garmin.com`. It uses Garmin’s file picker and import button. You never need to share passwords or cookies with the extension.
- Scanning, extraction and SHA-256 deduplication run locally. Once you confirm, the Garmin page uploads selected records. The extension has no separate backend, analytics or remote scripts.
- Local progress includes a label, file hashes, statuses, reasons and retry times. The CSV includes paths and hashes. Treat it as private.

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
