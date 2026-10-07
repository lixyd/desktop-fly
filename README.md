# backup-desktop-hardware

Private local-progress snapshot captured on 2026-10-07. Original repository histories are stored separately in migrated repositories.

Clone this private repository, then run:

```sh
python3 restore.py --destination /path/to/restore-root
```

Files restore under their original home-relative paths. The restore command verifies archive parts and every restored file by SHA-256. Use an empty destination; it refuses to overwrite existing files. This preserves file content and executable modes, not a full macOS system image. Dependencies/build products and redownloadable original course videos are excluded. Credentials are held only in the encrypted backup-private-vault repository. Save the recovery key outside this Mac before formatting.
