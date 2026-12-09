export type Container = Readonly<{$: "Running" | "Stopped" | "OtherContainerState"}>;
export type ContainerAction = Readonly<{$: "StopContainer" | "StartContainer" | "LeaveContainer"}>;

declare const Policy: Readonly<{
  minecraft(state: Container): ContainerAction;
}>;
export default Policy;
