import ./Policy.bend as P

law ordinary_nonowner_denied:
  for home: P.Bit
  for personal: P.Bit
  {P.ordinary(P.OtherUser{}, home, personal) == P.Deny{} : P.Access}

law ordinary_personal_owner_allowed:
  {P.ordinary(P.Owner{}, P.No{}, P.Yes{}) == P.Permit{} : P.Access}

law owner_nonowner_denied:
  for scope: P.Scope
  for g: P.Bit
  for u: P.Bit
  {P.owner_control(P.OtherUser{}, scope, g, u) == P.Deny{} : P.Access}

law wrong_context_denied:
  for g: P.Bit
  for u: P.Bit
  {P.owner_control(P.Owner{}, P.Elsewhere{}, g, u) == P.Deny{} : P.Access}

law guild_requires_guild_install:
  for u: P.Bit
  {P.owner_control(P.Owner{}, P.HomeGuild{}, P.No{}, u) == P.Deny{} : P.Access}

law private_owner_allowed:
  for g: P.Bit
  {P.owner_control(P.Owner{}, P.Private{}, g, P.Yes{}) == P.Permit{} : P.Access}

law guild_command_denies_foreign:
  for registered: P.Bit
  for owner: P.Bit
  {P.guild_command(P.No{}, registered, owner) == P.Deny{} : P.Access}

law reveal_expired_denied:
  for channel: P.Bit
  for user: P.Bit
  {P.reveal_access(P.Yes{}, channel, user) == P.Deny{} : P.Access}

law foreign_requester_denied:
  {P.reveal_access(P.No{}, P.Yes{}, P.No{}) == P.Deny{} : P.Access}

law busy_beats_cooldown:
  for wait: P.Bit
  {P.owner_operation(P.Yes{}, wait) == P.Busy{} : P.Control}

law unknown_container_no_effect:
  {P.minecraft(P.OtherContainerState{}) == P.LeaveContainer{} : P.ContainerAction}

law foreign_voice_channel_rejected:
  for full: P.Bit
  for playing: P.Bit
  {P.voice_enqueue(P.Yes{}, full, playing) == P.OtherChannel{} : P.Voice}

law unconfirmed_update_denied:
  for busy: P.Bit
  {P.update_entry(P.No{}, busy) == P.Unconfirmed{} : P.Update}

law expired_marker_never_sends:
  for changed: P.Bit
  {P.startup_notice(P.Yes{}, changed) == P.DropMarker{} : P.Notice}

law no_notice_on_same_boot:
  {P.startup_notice(P.No{}, P.No{}) == P.KeepMarker{} : P.Notice}

law foreign_notice_channel_denied:
  for guild: P.Bit
  for text: P.Bit
  {P.destination(P.No{}, guild, text) == P.Deny{} : P.Access}
