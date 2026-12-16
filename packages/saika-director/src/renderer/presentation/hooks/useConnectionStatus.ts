import { useConnectionStore } from '@/renderer/presentation/stores/system/connection.store';

/** The network state of the window: whether it is connected and the channels of the connected Lanes. */
export function useConnectionStatus() {
  const isConnected = useConnectionStore((state) => state.isConnected);
  const connectedChannels = useConnectionStore((state) => state.connectedChannels);
  return { isConnected, connectedChannels };
}
