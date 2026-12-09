import Base
import ../shared/Types.bend as T

def presence_slot(skip: T.Bit, rank: U32) -> U32:
  match skip:
    case T.No{}:
      rank
    case T.Yes{}:
      (rank + 1 : U32)
