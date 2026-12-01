# @sasakiuri/saika-ipc

## 0.2.0

### Minor Changes

- Add typed preload bridges for procedure namespaces and validated event subscriptions. Procedure calls accept the input type before schema parsing.
- Add a main-process registry that checks a complete contract before installing channels and rolls back a failed registration.
