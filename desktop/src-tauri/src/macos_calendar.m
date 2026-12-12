#import <AppKit/AppKit.h>
#import <EventKit/EventKit.h>
#import <Foundation/Foundation.h>

// Apple Calendar for the database sync. One entry point takes a JSON request
// ({"op": ..., ...}) and answers JSON ({"ok": value} or {"error": text}), so
// the Rust side stays one function. Times cross as local wall time:
// "YYYY-MM-DD" for all-day events (end day inclusive), "YYYY-MM-DDTHH:mm"
// otherwise. Blocking: never call it on the main thread.

static EKEventStore *blok_store(void) {
  static EKEventStore *store;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ store = [[EKEventStore alloc] init]; });
  return store;
}

static NSString *access_name(void) {
  switch ([EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent]) {
    case EKAuthorizationStatusNotDetermined: return @"notDetermined";
    case EKAuthorizationStatusRestricted: return @"restricted";
    case EKAuthorizationStatusDenied: return @"denied";
    case EKAuthorizationStatusFullAccess: return @"authorized";
    case EKAuthorizationStatusWriteOnly: return @"writeOnly";
  }
  return @"denied";
}

static NSString *two(NSInteger n) { return [NSString stringWithFormat:@"%02ld", (long)n]; }

static NSString *wall(NSDate *date, BOOL day) {
  NSDateComponents *c = [[NSCalendar currentCalendar] components:NSCalendarUnitYear | NSCalendarUnitMonth | NSCalendarUnitDay | NSCalendarUnitHour | NSCalendarUnitMinute fromDate:date];
  NSString *d = [NSString stringWithFormat:@"%04ld-%@-%@", (long)c.year, two(c.month), two(c.day)];
  return day ? d : [NSString stringWithFormat:@"%@T%@:%@", d, two(c.hour), two(c.minute)];
}

/// Local midnight of the day, plus hour and minute when the text has them.
static NSDate *parse_wall(NSString *text) {
  if (![text isKindOfClass:[NSString class]] || text.length < 10) return nil;
  NSDateComponents *c = [[NSDateComponents alloc] init];
  c.year = [[text substringWithRange:NSMakeRange(0, 4)] integerValue];
  c.month = [[text substringWithRange:NSMakeRange(5, 2)] integerValue];
  c.day = [[text substringWithRange:NSMakeRange(8, 2)] integerValue];
  if (text.length >= 16) {
    c.hour = [[text substringWithRange:NSMakeRange(11, 2)] integerValue];
    c.minute = [[text substringWithRange:NSMakeRange(14, 2)] integerValue];
  }
  return [[NSCalendar currentCalendar] dateFromComponents:c];
}

static NSString *hex(CGColorRef color) {
  NSColor *rgb = [[NSColor colorWithCGColor:color] colorUsingColorSpace:[NSColorSpace sRGBColorSpace]];
  if (rgb == nil) return nil;
  return [NSString stringWithFormat:@"#%02x%02x%02x", (int)lround(rgb.redComponent * 255), (int)lround(rgb.greenComponent * 255), (int)lround(rgb.blueComponent * 255)];
}

static NSDictionary *calendar_json(EKCalendar *calendar) {
  NSMutableDictionary *out = [@{
    @"id": calendar.calendarIdentifier,
    @"title": calendar.title ?: @"",
    @"writable": @(calendar.allowsContentModifications),
    @"source": calendar.source.title ?: @"",
  } mutableCopy];
  NSString *color = calendar.CGColor ? hex(calendar.CGColor) : nil;
  if (color) out[@"color"] = color;
  return out;
}

static NSDictionary *event_json(EKEvent *event) {
  NSString *end;
  if (event.allDay) {
    // An all-day end is the last day's 23:59:59, or the next midnight: both mean that last day.
    NSDate *last = [event.endDate dateByAddingTimeInterval:-1];
    end = wall([last compare:event.startDate] == NSOrderedAscending ? event.startDate : last, YES);
  } else {
    end = wall(event.endDate, NO);
  }
  NSDate *modified = event.lastModifiedDate ?: event.creationDate;
  NSMutableDictionary *out = [@{
    @"id": event.eventIdentifier ?: @"",
    @"externalId": event.calendarItemExternalIdentifier ?: event.eventIdentifier ?: @"",
    @"calendarId": event.calendar.calendarIdentifier ?: @"",
    @"title": event.title ?: @"",
    @"start": wall(event.startDate, event.allDay),
    @"end": end,
    @"allDay": @(event.allDay),
    @"lastModified": @(modified ? (long long)(modified.timeIntervalSince1970 * 1000) : 0),
    @"recurring": @(event.hasRecurrenceRules),
  } mutableCopy];
  if (event.URL) out[@"url"] = event.URL.absoluteString;
  if (event.notes) out[@"notes"] = event.notes;
  return out;
}

static EKCalendar *calendar_named(NSString *identifier) {
  if (![identifier isKindOfClass:[NSString class]]) return nil;
  EKCalendar *calendar = [blok_store() calendarWithIdentifier:identifier];
  return calendar.allowsContentModifications ? calendar : nil;
}

static id fail(NSString *message) { return @{@"error": message}; }

static id request_access(void) {
  dispatch_semaphore_t answered = dispatch_semaphore_create(0);
  __block BOOL granted = NO;
  [blok_store() requestFullAccessToEventsWithCompletion:^(BOOL ok, NSError * __unused error) {
    granted = ok;
    dispatch_semaphore_signal(answered);
  }];
  dispatch_semaphore_wait(answered, DISPATCH_TIME_FOREVER);
  if (granted) [blok_store() reset];
  return @{@"ok": @(granted)};
}

static id create_calendar(NSString *title) {
  if (![title isKindOfClass:[NSString class]] || title.length == 0 || title.length > 100) return fail(@"Nom de calendrier invalide.");
  EKEventStore *store = blok_store();
  EKSource *source = store.defaultCalendarForNewEvents.source;
  if (source == nil) {
    for (EKSource *each in store.sources) {
      if (each.sourceType == EKSourceTypeCalDAV && [each.title isEqualToString:@"iCloud"]) { source = each; break; }
    }
  }
  if (source == nil) {
    for (EKSource *each in store.sources) {
      if (each.sourceType == EKSourceTypeLocal) { source = each; break; }
    }
  }
  if (source == nil) return fail(@"Aucun compte de calendrier sur ce Mac.");
  EKCalendar *calendar = [EKCalendar calendarForEntityType:EKEntityTypeEvent eventStore:store];
  calendar.title = title;
  calendar.source = source;
  NSError *error = nil;
  if (![store saveCalendar:calendar commit:YES error:&error]) return fail(error.localizedDescription ?: @"Calendrier refusé.");
  return @{@"ok": calendar_json(calendar)};
}

static id list_events(NSDictionary *request) {
  EKCalendar *calendar = calendar_named(request[@"calendarId"]);
  NSDate *from = parse_wall(request[@"from"]);
  NSDate *to = parse_wall(request[@"to"]);
  if (calendar == nil) return fail(@"Calendrier introuvable ou en lecture seule.");
  if (from == nil || to == nil) return fail(@"Période invalide.");
  to = [[NSCalendar currentCalendar] dateByAddingUnit:NSCalendarUnitDay value:1 toDate:to options:0];
  NSPredicate *predicate = [blok_store() predicateForEventsWithStartDate:from endDate:to calendars:@[calendar]];
  NSMutableArray *out = [NSMutableArray array];
  for (EKEvent *event in [blok_store() eventsMatchingPredicate:predicate]) [out addObject:event_json(event)];
  return @{@"ok": out};
}

static id find_events(NSDictionary *request) {
  EKCalendar *calendar = calendar_named(request[@"calendarId"]);
  NSArray *ids = request[@"externalIds"];
  if (calendar == nil) return fail(@"Calendrier introuvable ou en lecture seule.");
  if (![ids isKindOfClass:[NSArray class]]) return fail(@"Identifiants invalides.");
  NSMutableArray *out = [NSMutableArray array];
  for (NSString *externalId in ids) {
    if (![externalId isKindOfClass:[NSString class]]) continue;
    for (EKCalendarItem *item in [blok_store() calendarItemsWithExternalIdentifier:externalId]) {
      if ([item isKindOfClass:[EKEvent class]] && [item.calendar.calendarIdentifier isEqualToString:calendar.calendarIdentifier]) {
        [out addObject:event_json((EKEvent *)item)];
        break;
      }
    }
  }
  return @{@"ok": out};
}

static id save_event(NSDictionary *request) {
  EKEventStore *store = blok_store();
  EKCalendar *calendar = calendar_named(request[@"calendarId"]);
  NSDictionary *fields = request[@"fields"];
  NSString *identifier = request[@"id"];
  if (calendar == nil) return fail(@"Calendrier introuvable ou en lecture seule.");
  if (![fields isKindOfClass:[NSDictionary class]]) return fail(@"Événement invalide.");
  EKEvent *event;
  if ([identifier isKindOfClass:[NSString class]]) {
    event = [store eventWithIdentifier:identifier];
    if (event == nil) return fail(@"Événement introuvable.");
    if (event.hasRecurrenceRules) return fail(@"Événement récurrent : laissé tel quel.");
  } else {
    event = [EKEvent eventWithEventStore:store];
    event.calendar = calendar;
  }
  BOOL allDay = [fields[@"allDay"] boolValue];
  NSDate *start = parse_wall(fields[@"start"]);
  NSDate *end = parse_wall(fields[@"end"]);
  if (start == nil || end == nil) return fail(@"Dates invalides.");
  if (allDay) {
    end = [[NSCalendar currentCalendar] dateBySettingHour:23 minute:59 second:59 ofDate:end options:0];
    event.timeZone = nil;
  }
  event.title = [fields[@"title"] isKindOfClass:[NSString class]] ? fields[@"title"] : @"";
  event.allDay = allDay;
  event.startDate = start;
  event.endDate = end;
  NSString *url = fields[@"url"];
  event.URL = [url isKindOfClass:[NSString class]] ? [NSURL URLWithString:url] : nil;
  if ([fields[@"notes"] isKindOfClass:[NSString class]]) event.notes = fields[@"notes"];
  NSError *error = nil;
  if (![store saveEvent:event span:EKSpanThisEvent commit:YES error:&error]) return fail(error.localizedDescription ?: @"Événement refusé.");
  return @{@"ok": event_json(event)};
}

static id remove_event(NSString *identifier) {
  if (![identifier isKindOfClass:[NSString class]]) return fail(@"Identifiant invalide.");
  EKEvent *event = [blok_store() eventWithIdentifier:identifier];
  if (event == nil) return @{@"ok": @YES};
  if (event.hasRecurrenceRules) return fail(@"Événement récurrent : laissé tel quel.");
  NSError *error = nil;
  if (![blok_store() removeEvent:event span:EKSpanThisEvent commit:YES error:&error]) return fail(error.localizedDescription ?: @"Suppression refusée.");
  return @{@"ok": @YES};
}

static id answer(NSDictionary *request) {
  NSString *op = request[@"op"];
  if ([op isEqualToString:@"access"]) return @{@"ok": access_name()};
  if ([op isEqualToString:@"requestAccess"]) return request_access();
  if (![access_name() isEqualToString:@"authorized"]) return fail(@"Blok n'a pas accès à Calendrier.");
  if ([op isEqualToString:@"calendars"]) {
    NSMutableArray *out = [NSMutableArray array];
    for (EKCalendar *calendar in [blok_store() calendarsForEntityType:EKEntityTypeEvent]) [out addObject:calendar_json(calendar)];
    return @{@"ok": out};
  }
  if ([op isEqualToString:@"createCalendar"]) return create_calendar(request[@"title"]);
  if ([op isEqualToString:@"events"]) return list_events(request);
  if ([op isEqualToString:@"find"]) return find_events(request);
  if ([op isEqualToString:@"save"]) return save_event(request);
  if ([op isEqualToString:@"remove"]) return remove_event(request[@"id"]);
  return fail(@"Opération inconnue.");
}

char *blok_calendar_call(const char *request_json) {
  @autoreleasepool {
    NSData *data = [NSData dataWithBytes:request_json length:strlen(request_json)];
    id request = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    id result = [request isKindOfClass:[NSDictionary class]] ? answer(request) : fail(@"Requête invalide.");
    NSData *out = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
    if (out == nil) out = [@"{\"error\":\"Réponse illisible.\"}" dataUsingEncoding:NSUTF8StringEncoding];
    char *text = malloc(out.length + 1);
    memcpy(text, out.bytes, out.length);
    text[out.length] = 0;
    return text;
  }
}

void blok_calendar_free(char *text) { free(text); }

/// Calls `changed` whenever the calendar database changes (an edit on the phone arriving through iCloud included).
void blok_calendar_observe(void (*changed)(void)) {
  [[NSNotificationCenter defaultCenter] addObserverForName:EKEventStoreChangedNotification
                                                    object:blok_store()
                                                     queue:nil
                                                usingBlock:^(NSNotification * __unused note) { changed(); }];
}
