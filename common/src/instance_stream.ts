// The members of a socket.io server socket that the listener uses. Typed
// structurally so common does not depend on socket.io: each app passes its own
// Socket type and gets it back in forwardViaCallback.
export interface InstanceStreamSocket {
  readonly id: string;
  readonly connected: boolean;
  emit(event: string, ...args: any[]): unknown;
}

// Application instance data stream forwarding adapter
export default class InstanceStreamListener<S extends InstanceStreamSocket = InstanceStreamSocket> {
  public readonly listenMap = new Map<string, S[]>();

  public constructor() {}

  public requestForward(socket: S, instanceUuid: string) {
    if (this.listenMap.has(instanceUuid)) {
      const sockets = this.listenMap.get(instanceUuid);
      if (!sockets) return;
      for (const iterator of sockets)
        if (iterator.id === socket.id)
          throw new Error(
            `This Socket ${socket.id} already exists in the specified instance listening table`
          );
      sockets.push(socket);
    } else {
      this.listenMap.set(instanceUuid, [socket]);
    }
  }

  public cannelForward(socket: S, instanceUuid: string) {
    if (!this.listenMap.has(instanceUuid))
      throw new Error(`The specified ${instanceUuid} does not exist in the listening table`);
    const socketList = this.listenMap.get(instanceUuid);
    socketList?.forEach((v, index) => {
      if (v.id === socket.id) socketList?.splice(index, 1);
    });
  }

  public forward(instanceUuid: string, data: any) {
    const sockets = this.listenMap.get(instanceUuid);
    sockets?.forEach((socket) => {
      if (socket && socket.connected) socket.emit("instance/stdout", data);
    });
  }

  public forwardViaCallback(instanceUuid: string, callback: (socket: S) => void) {
    if (this.listenMap.has(instanceUuid)) {
      const sockets = this.listenMap.get(instanceUuid);
      sockets?.forEach((socket) => {
        if (socket && socket.connected) callback(socket);
      });
    }
  }

  public hasListenInstance(instanceUuid: string) {
    return this.listenMap.has(instanceUuid) && this.listenMap?.get(instanceUuid)!.length > 0;
  }
}
