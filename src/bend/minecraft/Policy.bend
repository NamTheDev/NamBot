type Container is Data:
  Running{}
  Stopped{}
  OtherContainerState{}

type ContainerAction is Data:
  StopContainer{}
  StartContainer{}
  LeaveContainer{}

def minecraft(state: Container) -> ContainerAction:
  match state:
    case Running{}:
      StopContainer{}
    case Stopped{}:
      StartContainer{}
    case OtherContainerState{}:
      LeaveContainer{}
