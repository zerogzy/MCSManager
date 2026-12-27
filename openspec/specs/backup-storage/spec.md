# backup-storage Specification

## Purpose

Defines the panel-wide S3 storage settings for instance backups: who can change them, how they reach the nodes, how the secret key is protected, how a connection is tested, and how a node gets the backup component it needs to use the storage.

## Requirements

### Requirement: Storage Settings
The panel SHALL hold one storage configuration for all nodes: S3 address, bucket, optional folder, Access Key and Secret Key. Only administrators SHALL read or change it. The address MUST be an `http` or `https` URL; private addresses and IP addresses SHALL be accepted. Each instance SHALL use its own folder in the bucket, named by the instance ID. The settings page SHALL advise using a separate bucket and key for backups.

#### Scenario: Private address is accepted
- **WHEN** an administrator saves `http://192.168.1.10:9000` as the address
- **THEN** the settings are saved

#### Scenario: Regular user cannot read the settings
- **WHEN** a regular user requests the storage settings
- **THEN** the request is refused

#### Scenario: Missing field is refused
- **WHEN** an administrator saves settings without a bucket
- **THEN** the request is refused and the stored settings are unchanged

### Requirement: Secret Key Protection
The panel MUST NOT send the stored Secret Key to a browser; it SHALL only report whether one is stored. Saving with an empty Secret Key SHALL keep the stored one. The Secret Key and Access Key MUST NOT appear in the panel log, the node log, the operation log, a process command line, or the environment of instance processes. On the node the settings SHALL be stored in a file readable only by the daemon's own user where the system supports it.

#### Scenario: Reading the settings
- **WHEN** an administrator opens the backup settings after a key was saved
- **THEN** the response contains no Secret Key, and the field says that a key is saved and that leaving it empty keeps it

#### Scenario: Saving another settings tab
- **WHEN** an administrator saves an unrelated settings tab
- **THEN** the stored storage settings are unchanged

#### Scenario: Instance process environment
- **WHEN** an instance starts on a node with configured storage
- **THEN** its environment contains neither key

### Requirement: Distribution to Nodes
The panel SHALL send the complete settings to a node each time the node connects and authenticates, and to every connected node when they are saved, retrying a connected node that did not accept them. A node SHALL replace its settings as a whole, SHALL treat empty settings as "not configured", and SHALL keep them across restarts, so scheduled backups run while the panel is offline.

#### Scenario: Node added later
- **WHEN** a new node is added after the storage was configured
- **THEN** it can run backups without further configuration

#### Scenario: Panel offline
- **WHEN** the panel is stopped and a scheduled backup fires on a node
- **THEN** the backup runs with the stored settings

### Requirement: Nodes with Outdated or Competing Settings
A node that is offline during a change SHALL keep using its previous settings until it reconnects. A node managed by two panels uses the settings it received last; this is not supported.

#### Scenario: Node offline during a change
- **WHEN** the settings are changed while a node is offline, and the node reconnects later
- **THEN** the node uses its previous settings until then and the new ones afterwards

### Requirement: Connection Test
Saving SHALL succeed even if a node cannot reach the storage. After saving, and on request before saving, the panel SHALL test the connection from every node and show the outcome as one message that disappears by itself; it MUST NOT leave results on the page. The test SHALL check that the bucket is reachable with the given keys and MUST NOT create the bucket. A test SHALL end within 6 seconds per node.

#### Scenario: One node cannot connect
- **WHEN** settings are saved, node A reaches the storage and node B does not
- **THEN** the settings are saved and one message says so and names B with the reason

#### Scenario: All nodes connect
- **WHEN** an administrator tests the connection and every node reaches the storage
- **THEN** one success message appears and disappears after a few seconds, and the page is unchanged

#### Scenario: Wrong key
- **WHEN** the test uses a wrong Secret Key
- **THEN** the result says that the storage refused access

### Requirement: Connection Test Message
The message of a connection test SHALL name the nodes that cannot connect with a short reason, and the offline nodes, which are not tested; beyond three such nodes it SHALL name three and give the total number. When no node could be tested, it SHALL say so.

#### Scenario: A node is offline
- **WHEN** an administrator tests the connection, node A reaches the storage and node B is offline
- **THEN** a warning says that the connection works and that B is offline and was not tested

#### Scenario: Many nodes cannot connect
- **WHEN** five nodes cannot reach the storage
- **THEN** the message names three of them with their reasons and says that there are five

### Requirement: Changing the Storage
Changing the bucket or folder while a configuration exists SHALL require a confirmation that existing backups are not moved and will not be visible. Changing only the address or the keys SHALL NOT ask. After the address changed, the node SHALL read the list of an instance from the storage again before it relies on it; when the data stayed on the previous server, the instance SHALL be deletable, and the confirmation SHALL say that data remains elsewhere.

#### Scenario: Another server with the same bucket name
- **WHEN** an administrator changes the address to a server whose bucket has the same name and holds no backups
- **THEN** the backup page shows an empty list, and changing the address back shows the earlier backups again

### Requirement: Clearing the Storage and Returning to It
An administrator SHALL be able to clear the settings after a confirmation that says that backups and restores stop working on all instances and that the backups in the bucket are not deleted. After the previous bucket and folder are configured again, the backups there SHALL be listed again.

#### Scenario: Bucket changed and changed back
- **WHEN** an administrator changes the bucket, confirms, and later sets the previous bucket again
- **THEN** the backup page first shows an empty list and afterwards the earlier backups

#### Scenario: Settings cleared
- **WHEN** an administrator clears the settings
- **THEN** every instance shows "no storage configured" and no object in the bucket is deleted

### Requirement: Backup Component on the Node
A node SHALL need a specific version of the backup component, which install packages and images contain. When the component is missing or has another version, the node SHALL download it at start for its own platform and MUST verify it against a hash that is part of the daemon code before running it.

#### Scenario: Node upgraded through self-update
- **WHEN** a node without the component starts a version that supports backups and can reach the download address
- **THEN** the component is installed and backups work without further action

#### Scenario: Altered download
- **WHEN** the downloaded file does not match the expected hash
- **THEN** it is deleted, never executed, and the component stays missing

### Requirement: Missing Backup Component
A missing backup component MUST NOT keep the daemon from starting. While it is missing, the backup page SHALL say so, and administrators SHALL be able to start the download again without restarting the daemon.

#### Scenario: Download fails
- **WHEN** the download address cannot be reached
- **THEN** the daemon runs normally, the backup page says that the node lacks the backup component, and an administrator can retry there
