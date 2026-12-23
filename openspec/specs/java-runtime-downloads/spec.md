# java-runtime-downloads Specification

## Purpose

Covers the daemon-managed Java runtime list that administrators fill by downloading a JDK distribution through the panel, and the rules that keep that download inside the daemon's Java data directory.

## Requirements

### Requirement: Java Runtime Download Parameters
A Java runtime download request SHALL name a supported distribution (currently only `zulu`) and a version made only of one to three digits optionally followed by up to three dot-separated numeric parts (for example `21` or `17.0.2`). The panel and the daemon SHALL both reject any other name or version with a localized error before any directory, record, or network request is created.

#### Scenario: Supported major version is accepted
- **WHEN** an administrator requests a download with name `zulu` and version `21`
- **THEN** the request passes validation and the download starts

#### Scenario: Path-like version is rejected
- **WHEN** a download request carries a version such as `../../evil`, `21/..`, `21\..\x`, an empty string, or a non-string value
- **THEN** the request is rejected with a localized error and no directory or record is created

#### Scenario: Unsupported distribution is rejected
- **WHEN** a download request carries a name other than a supported distribution, including path-like names
- **THEN** the request is rejected with a localized error and no directory or record is created

### Requirement: Java Runtime Install Directory Containment
The daemon SHALL install each downloaded runtime into a directory that resolves strictly inside its Java data directory, and SHALL refuse the download with a localized error when the resolved directory would be the data directory itself or outside it.

#### Scenario: Resolved directory stays inside the data directory
- **WHEN** a valid download is installed
- **THEN** its files are written only under the daemon's Java data directory
