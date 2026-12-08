import ./Policy.bend as Policy

law nonhuman_is_silent:
  for address: Policy.Address
  for plain: Policy.Flag
  for rule: Policy.RuleState
  for cooling: Policy.Flag
  {Policy.decide(Policy.No{}, cooling, rule, address, plain) == Policy.Ignore{} : Policy.Decision}

law cooldown_is_silent:
  for address: Policy.Address
  for plain: Policy.Flag
  for rule: Policy.RuleState
  {Policy.decide(Policy.Yes{}, Policy.Yes{}, rule, address, plain) == Policy.Ignore{} : Policy.Decision}

law missing_is_silent:
  for human: Policy.Flag
  for cooling: Policy.Flag
  for address: Policy.Address
  for plain: Policy.Flag
  {Policy.decide(human, cooling, Policy.Missing{}, address, plain) == Policy.Ignore{} : Policy.Decision}

law disabled_is_silent:
  for address: Policy.Address
  for plain: Policy.Flag
  {Policy.decide(Policy.Yes{}, Policy.No{}, Policy.Disabled{}, address, plain) == Policy.Ignore{} : Policy.Decision}

law plain_needs_opt_in:
  {Policy.decide(Policy.Yes{}, Policy.No{}, Policy.Active{}, Policy.Plain{}, Policy.No{}) == Policy.Ignore{} : Policy.Decision}

law opted_in_plain_replies:
  {Policy.decide(Policy.Yes{}, Policy.No{}, Policy.Active{}, Policy.Plain{}, Policy.Yes{}) == Policy.Reply{} : Policy.Decision}

law eligible_mention_replies:
  for plain: Policy.Flag
  {Policy.decide(Policy.Yes{}, Policy.No{}, Policy.Active{}, Policy.Direct{}, plain) == Policy.Reply{} : Policy.Decision}
