# Spec Delta

## ADDED Requirements

### Requirement: Cooldown Key Is the Request Path
The per-user, per-path cooldown limiter SHALL derive its path from the request path only. Request headers such as `Host` MUST NOT change which cooldown a request counts against.

#### Scenario: Cooldown ignores the Host header
- **WHEN** a non-administrator repeats a cooldown-limited request inside the window with a different `Host` header, including a `Host` value containing `/`, `?` or `#`
- **THEN** the repeated request is rejected by the cooldown exactly as if the `Host` header were unchanged

#### Scenario: Different paths keep separate cooldowns
- **WHEN** a non-administrator calls two different cooldown-limited paths inside the window
- **THEN** each path is counted separately
