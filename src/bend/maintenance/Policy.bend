import ../shared/Types.bend as T

type Update is Data:
  Unconfirmed{}
  UpdateBusy{}
  CanCheckUpdate{}

type Notice is Data:
  DropMarker{}
  KeepMarker{}
  DeliverNotice{}

def update_entry(confirmed: T.Bit, busy: T.Bit) -> Update:
  match confirmed:
    case T.No{}:
      Unconfirmed{}
    case T.Yes{}:
      match busy:
        case T.No{}:
          CanCheckUpdate{}
        case T.Yes{}:
          UpdateBusy{}

def startup_notice(expired: T.Bit, changed_boot: T.Bit) -> Notice:
  match expired:
    case T.No{}:
      match changed_boot:
        case T.No{}:
          KeepMarker{}
        case T.Yes{}:
          DeliverNotice{}
    case T.Yes{}:
      DropMarker{}

def destination(same_channel: T.Bit, same_guild: T.Bit, guild_text: T.Bit) -> T.Access:
  match same_channel:
    case T.No{}:
      T.Deny{}
    case T.Yes{}:
      match same_guild:
        case T.No{}:
          T.Deny{}
        case T.Yes{}:
          match guild_text:
            case T.No{}:
              T.Deny{}
            case T.Yes{}:
              T.Permit{}

def report_input(service: T.Bit, outcome: T.Bit, operation: T.Bit, reason_allowed: T.Bit) -> T.Access:
  match service:
    case T.No{}:
      T.Deny{}
    case T.Yes{}:
      match outcome:
        case T.No{}:
          T.Deny{}
        case T.Yes{}:
          match operation:
            case T.No{}:
              T.Deny{}
            case T.Yes{}:
              match reason_allowed:
                case T.No{}:
                  T.Deny{}
                case T.Yes{}:
                  T.Permit{}
