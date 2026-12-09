import ./Policy.bend as P
import ../shared/Types.bend as T

law absent_previous_keeps_rank:
  for rank: U32
  {P.presence_slot(T.No{}, rank) == rank : U32}
