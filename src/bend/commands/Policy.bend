import Base
import ../shared/Types.bend as T

type Actor is Data:
  Owner{}
  OtherUser{}

type Scope is Data:
  HomeGuild{}
  Private{}
  Elsewhere{}

type Command is Data:
  MinecraftCommand{}
  StatusCommand{}
  OtherCommand{}

type Control is Data:
  Busy{}
  Throttle{}
  Proceed{}

def ordinary(actor: Actor, home: T.Bit, personal: T.Bit) -> T.Access:
  match actor:
    case OtherUser{}:
      T.Deny{}
    case Owner{}:
      match home:
        case T.No{}:
          match personal:
            case T.No{}:
              T.Deny{}
            case T.Yes{}:
              T.Permit{}
        case T.Yes{}:
          T.Permit{}

def owner_control(actor: Actor, scope: Scope, guild_install: T.Bit, user_install: T.Bit) -> T.Access:
  match actor:
    case OtherUser{}:
      T.Deny{}
    case Owner{}:
      match scope:
        case Elsewhere{}:
          T.Deny{}
        case HomeGuild{}:
          match guild_install:
            case T.No{}:
              T.Deny{}
            case T.Yes{}:
              T.Permit{}
        case Private{}:
          match user_install:
            case T.No{}:
              T.Deny{}
            case T.Yes{}:
              T.Permit{}

def guild_command(actual: T.Bit, registered: T.Bit, strict_owner: T.Bit) -> T.Access:
  match actual:
    case T.No{}:
      T.Deny{}
    case T.Yes{}:
      match registered:
        case T.No{}:
          T.Deny{}
        case T.Yes{}:
          match strict_owner:
            case T.No{}:
              T.Deny{}
            case T.Yes{}:
              T.Permit{}

def reveal_access(expired: T.Bit, same_channel: T.Bit, same_user: T.Bit) -> T.Access:
  match expired:
    case T.No{}:
      match same_channel:
        case T.No{}:
          T.Deny{}
        case T.Yes{}:
          match same_user:
            case T.No{}:
              T.Deny{}
            case T.Yes{}:
              T.Permit{}
    case T.Yes{}:
      T.Deny{}

def owner_operation(busy: T.Bit, has_wait: T.Bit) -> Control:
  match busy:
    case T.No{}:
      match has_wait:
        case T.No{}:
          Proceed{}
        case T.Yes{}:
          Throttle{}
    case T.Yes{}:
      Busy{}

def cooldown_ms(command: Command) -> U32:
  match command:
    case MinecraftCommand{}:
      10000
    case StatusCommand{}:
      5000
    case OtherCommand{}:
      1000
