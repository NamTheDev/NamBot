import ./Policy.bend as P
import ../shared/Types.bend as T

law ordinary_nonowner_denied:
  for home: T.Bit
  for personal: T.Bit
  {P.ordinary(P.OtherUser{}, home, personal) == T.Deny{} : T.Access}

law ordinary_personal_owner_allowed:
  {P.ordinary(P.Owner{}, T.No{}, T.Yes{}) == T.Permit{} : T.Access}

law owner_nonowner_denied:
  for scope: P.Scope
  for g: T.Bit
  for u: T.Bit
  {P.owner_control(P.OtherUser{}, scope, g, u) == T.Deny{} : T.Access}

law wrong_context_denied:
  for g: T.Bit
  for u: T.Bit
  {P.owner_control(P.Owner{}, P.Elsewhere{}, g, u) == T.Deny{} : T.Access}

law guild_requires_guild_install:
  for u: T.Bit
  {P.owner_control(P.Owner{}, P.HomeGuild{}, T.No{}, u) == T.Deny{} : T.Access}

law private_owner_allowed:
  for g: T.Bit
  {P.owner_control(P.Owner{}, P.Private{}, g, T.Yes{}) == T.Permit{} : T.Access}

law guild_command_denies_foreign:
  for registered: T.Bit
  for owner: T.Bit
  {P.guild_command(T.No{}, registered, owner) == T.Deny{} : T.Access}

law reveal_expired_denied:
  for channel: T.Bit
  for user: T.Bit
  {P.reveal_access(T.Yes{}, channel, user) == T.Deny{} : T.Access}

law foreign_requester_denied:
  {P.reveal_access(T.No{}, T.Yes{}, T.No{}) == T.Deny{} : T.Access}

law busy_beats_cooldown:
  for wait: T.Bit
  {P.owner_operation(T.Yes{}, wait) == P.Busy{} : P.Control}
