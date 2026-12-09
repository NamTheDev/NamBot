import ./Policy.bend as P
import ../shared/Types.bend as T

law foreign_voice_channel_rejected:
  for full: T.Bit
  for playing: T.Bit
  {P.voice_enqueue(T.Yes{}, full, playing) == P.OtherChannel{} : P.Voice}
