type Flag is Data:
  No{}
  Yes{}

type Address is Data:
  NotAddressed{}
  Direct{}
  Plain{}

type RuleState is Data:
  Missing{}
  Disabled{}
  Active{}

type Decision is Data:
  Ignore{}
  Reply{}

def decide(human: Flag, cooling: Flag, rule: RuleState, address: Address, plain: Flag) -> Decision:
  match human:
    case No{}:
      Ignore{}
    case Yes{}:
      match cooling:
        case Yes{}:
          Ignore{}
        case No{}:
          match rule:
            case Missing{}:
              Ignore{}
            case Disabled{}:
              Ignore{}
            case Active{}:
              match address:
                case NotAddressed{}:
                  Ignore{}
                case Direct{}:
                  Reply{}
                case Plain{}:
                  match plain:
                    case No{}:
                      Ignore{}
                    case Yes{}:
                      Reply{}
