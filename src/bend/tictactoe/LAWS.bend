import ./Rule.bend as Rule

law keeps_cross:
  for mark: Rule.Cell
  {Rule.place(Rule.Cross{}, mark) == Rule.Cross{} : Rule.Cell}

law keeps_nought:
  for mark: Rule.Cell
  {Rule.place(Rule.Nought{}, mark) == Rule.Nought{} : Rule.Cell}
