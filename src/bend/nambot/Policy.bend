import Base

type Bit is Data:
  No{}
  Yes{}

type Actor is Data:
  Owner{}
  OtherUser{}

type Scope is Data:
  HomeGuild{}
  Private{}
  Elsewhere{}

type Access is Data:
  Deny{}
  Permit{}

type Command is Data:
  MinecraftCommand{}
  StatusCommand{}
  OtherCommand{}

type Control is Data:
  Busy{}
  Throttle{}
  Proceed{}

type Container is Data:
  Running{}
  Stopped{}
  OtherContainerState{}

type ContainerAction is Data:
  StopContainer{}
  StartContainer{}
  LeaveContainer{}

type Voice is Data:
  OtherChannel{}
  VoiceFull{}
  Enqueue{}
  StartPlayback{}

type Music is Data:
  WrongGuild{}
  NoLibrary{}
  MusicReady{}

type Update is Data:
  Unconfirmed{}
  UpdateBusy{}
  CanCheckUpdate{}

type Notice is Data:
  DropMarker{}
  KeepMarker{}
  DeliverNotice{}

def ordinary(actor: Actor, home: Bit, personal: Bit) -> Access:
  match actor:
    case OtherUser{}:
      Deny{}
    case Owner{}:
      match home:
        case No{}:
          match personal:
            case No{}:
              Deny{}
            case Yes{}:
              Permit{}
        case Yes{}:
          Permit{}

def owner_control(actor: Actor, scope: Scope, guild_install: Bit, user_install: Bit) -> Access:
  match actor:
    case OtherUser{}:
      Deny{}
    case Owner{}:
      match scope:
        case Elsewhere{}:
          Deny{}
        case HomeGuild{}:
          match guild_install:
            case No{}:
              Deny{}
            case Yes{}:
              Permit{}
        case Private{}:
          match user_install:
            case No{}:
              Deny{}
            case Yes{}:
              Permit{}

def guild_command(actual: Bit, registered: Bit, strict_owner: Bit) -> Access:
  match actual:
    case No{}:
      Deny{}
    case Yes{}:
      match registered:
        case No{}:
          Deny{}
        case Yes{}:
          match strict_owner:
            case No{}:
              Deny{}
            case Yes{}:
              Permit{}

def reveal_access(expired: Bit, same_channel: Bit, same_user: Bit) -> Access:
  match expired:
    case No{}:
      match same_channel:
        case No{}:
          Deny{}
        case Yes{}:
          match same_user:
            case No{}:
              Deny{}
            case Yes{}:
              Permit{}
    case Yes{}:
      Deny{}

def owner_operation(busy: Bit, has_wait: Bit) -> Control:
  match busy:
    case No{}:
      match has_wait:
        case No{}:
          Proceed{}
        case Yes{}:
          Throttle{}
    case Yes{}:
      Busy{}

def cooldown_ms(command: Command) -> U32:
  match command:
    case MinecraftCommand{}:
      10000
    case StatusCommand{}:
      5000
    case OtherCommand{}:
      1000

def presence_slot(skip: Bit, rank: U32) -> U32:
  match skip:
    case No{}:
      rank
    case Yes{}:
      (rank + 1 : U32)

def minecraft(state: Container) -> ContainerAction:
  match state:
    case Running{}:
      StopContainer{}
    case Stopped{}:
      StartContainer{}
    case OtherContainerState{}:
      LeaveContainer{}

def music_access(correct_guild: Bit, configured: Bit) -> Music:
  match correct_guild:
    case No{}:
      WrongGuild{}
    case Yes{}:
      match configured:
        case No{}:
          NoLibrary{}
        case Yes{}:
          MusicReady{}

def music_score(exact: Bit, partial: Bit, phrase: Bit) -> U32:
  match exact:
    case No{}:
      match partial:
        case No{}:
          match phrase:
            case No{}:
              0
            case Yes{}:
              1
        case Yes{}:
          2
    case Yes{}:
      3

def voice_enqueue(other_channel: Bit, full: Bit, playing: Bit) -> Voice:
  match other_channel:
    case No{}:
      match full:
        case No{}:
          match playing:
            case No{}:
              StartPlayback{}
            case Yes{}:
              Enqueue{}
        case Yes{}:
          VoiceFull{}
    case Yes{}:
      OtherChannel{}

def update_entry(confirmed: Bit, busy: Bit) -> Update:
  match confirmed:
    case No{}:
      Unconfirmed{}
    case Yes{}:
      match busy:
        case No{}:
          CanCheckUpdate{}
        case Yes{}:
          UpdateBusy{}

def startup_notice(expired: Bit, changed_boot: Bit) -> Notice:
  match expired:
    case No{}:
      match changed_boot:
        case No{}:
          KeepMarker{}
        case Yes{}:
          DeliverNotice{}
    case Yes{}:
      DropMarker{}

def destination(same_channel: Bit, same_guild: Bit, guild_text: Bit) -> Access:
  match same_channel:
    case No{}:
      Deny{}
    case Yes{}:
      match same_guild:
        case No{}:
          Deny{}
        case Yes{}:
          match guild_text:
            case No{}:
              Deny{}
            case Yes{}:
              Permit{}

def report_input(service: Bit, outcome: Bit, operation: Bit, reason_allowed: Bit) -> Access:
  match service:
    case No{}:
      Deny{}
    case Yes{}:
      match outcome:
        case No{}:
          Deny{}
        case Yes{}:
          match operation:
            case No{}:
              Deny{}
            case Yes{}:
              match reason_allowed:
                case No{}:
                  Deny{}
                case Yes{}:
                  Permit{}
