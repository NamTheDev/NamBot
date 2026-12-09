import ./Policy.bend as P

law unknown_container_no_effect:
  {P.minecraft(P.OtherContainerState{}) == P.LeaveContainer{} : P.ContainerAction}
