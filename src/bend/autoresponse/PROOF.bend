import ./LAWS.bend as Laws
import ./Policy.bend as Policy

def Laws.nonhuman_is_silent(address, plain, rule, cooling):
  {==}

def Laws.cooldown_is_silent(address, plain, rule):
  {==}

def Laws.missing_is_silent(human, cooling, address, plain):
  match human:
    case Policy.No{}:
      {==}
    case Policy.Yes{}:
      match cooling:
        case Policy.No{}:
          {==}
        case Policy.Yes{}:
          {==}

def Laws.disabled_is_silent(address, plain):
  {==}

def Laws.plain_needs_opt_in():
  {==}

def Laws.opted_in_plain_replies():
  {==}

def Laws.eligible_mention_replies(plain):
  {==}
