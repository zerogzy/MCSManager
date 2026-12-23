# Spec Delta

## ADDED Requirements

### Requirement: Multipart Gate Path Tail
The multipart gate's path tail SHALL be the last non-empty segment of the request path, compared in the percent-encoded form in which it was sent. The query string and the `Host` and `Origin` headers MUST NOT affect it.

#### Scenario: Path tail ignores query string and headers
- **WHEN** a multipart request for `/upload/<live credential>` carries a query string, a trailing slash, no `Origin` header, or an unusual `Host` header
- **THEN** the gate reads the same path tail and lets the request through

#### Scenario: Encoded characters are kept as sent
- **WHEN** the last path segment contains percent-encoded characters
- **THEN** the gate compares the segment in its percent-encoded form

#### Scenario: Dot segments are not resolved
- **WHEN** a multipart request path ends in a `.` or `..` segment after a live credential
- **THEN** the path tail is that dot segment and the request is refused
