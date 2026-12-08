type Cell is Data:
  Empty{}
  Cross{}
  Nought{}

def place(cell: Cell, mark: Cell) -> Cell:
  match cell:
    case Empty{}:
      mark
    case Cross{}:
      Cross{}
    case Nought{}:
      Nought{}
