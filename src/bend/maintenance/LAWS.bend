import ./Policy.bend as P
import ../shared/Types.bend as T

law unconfirmed_update_denied:
  for busy: T.Bit
  {P.update_entry(T.No{}, busy) == P.Unconfirmed{} : P.Update}

law expired_marker_never_sends:
  for changed: T.Bit
  {P.startup_notice(T.Yes{}, changed) == P.DropMarker{} : P.Notice}

law no_notice_on_same_boot:
  {P.startup_notice(T.No{}, T.No{}) == P.KeepMarker{} : P.Notice}

law foreign_notice_channel_denied:
  for guild: T.Bit
  for text: T.Bit
  {P.destination(T.No{}, guild, text) == T.Deny{} : T.Access}
