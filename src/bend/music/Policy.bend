import Base
import ../shared/Types.bend as T

type Voice is Data:
  OtherChannel{}
  VoiceFull{}
  Enqueue{}
  StartPlayback{}

type Music is Data:
  WrongGuild{}
  NoLibrary{}
  MusicReady{}

def music_access(correct_guild: T.Bit, configured: T.Bit) -> Music:
  match correct_guild:
    case T.No{}:
      WrongGuild{}
    case T.Yes{}:
      match configured:
        case T.No{}:
          NoLibrary{}
        case T.Yes{}:
          MusicReady{}

def music_score(exact: T.Bit, partial: T.Bit, phrase: T.Bit) -> U32:
  match exact:
    case T.No{}:
      match partial:
        case T.No{}:
          match phrase:
            case T.No{}:
              0
            case T.Yes{}:
              1
        case T.Yes{}:
          2
    case T.Yes{}:
      3

def voice_enqueue(other_channel: T.Bit, full: T.Bit, playing: T.Bit) -> Voice:
  match other_channel:
    case T.No{}:
      match full:
        case T.No{}:
          match playing:
            case T.No{}:
              StartPlayback{}
            case T.Yes{}:
              Enqueue{}
        case T.Yes{}:
          VoiceFull{}
    case T.Yes{}:
      OtherChannel{}
