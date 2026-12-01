import type { Dictionary } from "./ja";

/** English copy. Mirrors ja.ts exactly; Japanese is the source of truth for every claim. */
export const en: Dictionary = {
  meta: {
    siteName: "insyokuten",
    defaultTitle: "insyokuten | POS and table QR ordering for restaurants",
    description:
      "One system for table QR ordering, POS, kitchen display, floor service and checkout. No app for guests to install. Japanese and English.",
    features: {
      title: "Features",
      description:
        "POS and checkout, table QR ordering, kitchen display, floor service, menu management, lunch and dinner menus, online takeout and delivery, and store administration, shown on real screens.",
    },
    pricing: {
      title: "Plans",
      description:
        "Compare the Basic, Standard and Premium plans. Pricing is quoted for each restaurant's size and setup.",
    },
    how: {
      title: "How it works",
      description:
        "The six steps from first contact to opening day, and how a working day runs once the system is in place.",
    },
    contact: {
      title: "Contact and demo requests",
      description: "Ask about getting started, request a demo or ask about pricing.",
    },
    privacy: { title: "Privacy policy", description: "Privacy policy (in preparation)" },
    terms: { title: "Terms of service", description: "Terms of service (in preparation)" },
    credits: {
      title: "Photo credits",
      description: "Sources and licences of the dish photos shown inside product screens",
    },
    notFound: { title: "Page not found" },
  },

  common: {
    skip: "Skip to content",
    demo: "Request a demo",
    login: "Restaurant login",
    seeFeatures: "See the features",
    seePricing: "Compare plans",
    seeAllFeatures: "See all features",
    seeHow: "See how it works",
    contact: "Contact",
    backHome: "Back to the home page",
    switchLang: "日本語",
    switchLangLabel: "View this page in Japanese",
    menuOpen: "Open menu",
    menuClose: "Close menu",
    included: "Included",
    notIncluded: "Not included",
    planStandard: "Standard plan and above",
  },

  nav: {
    features: "Features",
    how: "How it works",
    pricing: "Plans",
    contact: "Contact",
  },

  hero: {
    kicker: "POS and table QR ordering for restaurants",
    titleLines: ["Order to checkout,", "all in one system."],
    lead: "Guests order from their own phone by scanning the table's QR code. Orders reach the POS and the kitchen screen at once, and floor staff are told when a dish is ready. Checkout happens in the same system.",
    facts: ["No app for guests to install", "Japanese and English", "Tax rate per item: 10% or 8%"],
    liveLabel: "Table A-3's order sent to the kitchen",
    deviceLabel: "Real screens: POS on a tablet, table QR menu on a phone, and the kitchen display",
  },

  problems: {
    kicker: "Everyday problems",
    title: "Five chores between order and checkout, reduced.",
    lead: "On busy nights and short-staffed days alike, the screens for guests and staff take over the steps you repeat every day.",
    before: "Before",
    after: "With insyokuten",
    items: [
      {
        problem: "Taking orders by ear and on paper slips",
        title: "Guests order on their own phones",
        body: "They scan the table's QR code. Requests for each dish go straight to the kitchen.",
      },
      {
        problem: "Messages lost between floor and kitchen",
        title: "Orders appear on the kitchen screen at once",
        body: "The kitchen marks each dish Done, and it shows up on floor staff phones as ready to serve.",
      },
      {
        problem: "Adding up bills and counting change",
        title: "One bill per table",
        body: "Extra rounds are added automatically. Enter the cash received and the change is shown.",
      },
      {
        problem: "Being called over for every extra order",
        title: "Extra orders from the guest's phone",
        body: "Guests can order again from the same table and check their order status and running total.",
      },
      {
        problem: "Dine-in, takeout and delivery handled separately",
        title: "Online orders follow the same flow",
        body: "Takeout and delivery orders go to the same kitchen screen once you accept them.",
      },
    ],
    fragments: {
      note: "麺かため",
      ready: "提供待ち",
      done: "完成",
      changeLabel: "お釣り",
      change: "¥3,550",
      reorder: "追加で注文する",
      pickup: "お持ち帰り",
      delivery: "配達",
    },
  },

  journey: {
    kicker: "The order flow",
    title: "One order, from the table to checkout.",
    lead: "We follow table A-3's shoyu ramen with “firm noodles” through the real screens.",
    steps: [
      {
        role: "Guest",
        title: "Scan the QR code",
        body: "The table's QR code opens that table's own menu. No app and no account.",
      },
      {
        role: "Guest",
        title: "Order with a request",
        body: "Pick dishes, add a request such as “firm noodles”, and send.",
      },
      {
        role: "Cashier",
        title: "The POS receives it",
        body: "The table map shows the order and total, with party size and seating time.",
      },
      {
        role: "Kitchen",
        title: "The kitchen cooks",
        body: "Tickets show requests as labels. The cook taps Done for each dish.",
      },
      {
        role: "Floor",
        title: "Floor staff serve",
        body: "Finished dishes appear on the server's phone; they tap Served once delivered.",
      },
      {
        role: "Cashier",
        title: "Checkout",
        body: "All of the table's orders are settled together, with change calculated from the cash received.",
      },
    ],
  },

  features: {
    kicker: "Features",
    title: "A screen for each role, all on the same data.",
    lead: "Cashier, kitchen, floor and guests each get only the screen they need, and every order moves through one shared flow.",
    pos: {
      tag: "POS and checkout",
      title: "Orders and checkout for every table, on one tablet",
      body: "Enter orders from a photo menu and send them to the kitchen. At checkout, type the cash received and the change is calculated. Receipts can be shown and printed.",
      points: [
        "Table map showing free, in-use and awaiting-checkout tables",
        "Tax-inclusive prices and included tax calculated automatically",
        "Cash checkout with change calculation",
      ],
    },
    qr: {
      tag: "Table QR ordering",
      title: "Your guests' phones become order terminals",
      body: "Scanning the QR code opens the table's own menu. Guests choose from photos, add requests and order, then follow their order status and running total.",
      points: [
        "No app to install, no sign-up",
        "Japanese or English",
        "Order again from the same table",
      ],
    },
    kitchen: {
      tag: "Kitchen display",
      title: "Kitchen tickets on a clear screen",
      body: "Orders line up as one ticket per table, with requests highlighted in red. Tapping Done for a dish notifies the floor staff.",
      points: [
        "Cooking and ready-to-serve tabs",
        "Time since each order",
        "Dine-in and online orders on one screen",
      ],
    },
    floor: {
      tag: "Floor service",
      title: "Ready dishes go straight to the floor",
      body: "Floor staff see dishes ready to serve on their phones, grouped by table, and tap Served once delivered.",
      points: [
        "Counts of dishes ready, dishes cooking and tables in use",
        "Waiting time in minutes",
        "Mark a whole table as served at once",
      ],
    },
    menu: {
      tag: "Menu management",
      title: "Update dishes and photos yourself",
      body: "Add dishes and change prices, tax rates, photos and sold-out status from the admin screen. Changes reach the POS, the table QR menu and online ordering.",
      points: [
        "A photo for each dish, optimized automatically",
        "Separate tax rates for dine-in and takeout",
        "Switch between on sale and sold out in one tap",
      ],
    },
    schedule: {
      tag: "Menu times",
      title: "Lunch and dinner menus switch on their own",
      body: "Set menus by weekday and time, and the POS, table QR menu and online ordering switch automatically. Dishes outside their time cannot be ordered.",
      points: [
        "Several time slots a day",
        "Overnight opening hours",
        "Preview the menu for any date and time",
      ],
    },
    online: {
      tag: "Online ordering and delivery",
      title: "Takeout and delivery orders reach the same kitchen",
      body: "Guests order for takeout or delivery from your restaurant's own ordering page. Accepted orders go to the kitchen screen, and you record handover, delivery and payment.",
      points: [
        "Guests choose a pickup time",
        "Set the delivery area, fee and minimum order",
        "Pause new orders when it gets busy",
      ],
    },
    admin: {
      tag: "Store administration",
      title: "Store settings and staff permissions",
      body: "Each staff member signs in with their own account, and their role decides which screens they can use. Table QR codes and your ordering page are set up from the admin screens.",
      points: [
        "Roles: owner, manager, cashier, floor, kitchen",
        "Show and print a QR code for each table",
        "Ordering page description, logo and cover photo",
        "Staff screens in Japanese or English",
      ],
    },
  },

  roles: {
    kicker: "Ease of use",
    title: "Screens each role can use without guessing.",
    lead: "Large buttons and only the information needed in the moment. Guests, cashier, kitchen and floor each see their own view.",
    tabsLabel: "Screen to show",
    tabs: [
      {
        id: "guest",
        label: "Guest",
        title: "No app, choose from photos",
        points: [
          "The menu opens straight from the QR code",
          "A request for each dish",
          "Switch between Japanese and English",
        ],
      },
      {
        id: "pos",
        label: "Cashier",
        title: "Table status and checkout on one screen",
        points: [
          "Menu buttons with photos",
          "Search dishes by name or code",
          "“Send to kitchen” and “Checkout” always in view",
        ],
      },
      {
        id: "kitchen",
        label: "Kitchen",
        title: "Large tickets, readable from across the kitchen",
        points: [
          "Dark background, easy to read in a kitchen",
          "Requests highlighted in red",
          "Floor staff notified when a dish is done",
        ],
      },
      {
        id: "floor",
        label: "Floor",
        title: "Only the dishes to carry, in your hand",
        points: [
          "Ready dishes grouped by table",
          "Waiting time in minutes",
          "Mark a whole table as served at once",
        ],
      },
    ],
  },

  pricing: {
    kicker: "Plans",
    title: "Three plans for the way you serve.",
    lead: "Pricing is quoted for each restaurant's size and setup. Get in touch and we will walk you through it.",
    priceLabel: "Price",
    price: "Contact us for pricing",
    featureColumn: "Feature",
    plans: [
      {
        id: "basic",
        name: "Basic",
        summary: "The dine-in essentials: table QR ordering, POS, kitchen and checkout.",
      },
      {
        id: "standard",
        name: "Standard",
        summary: "Everything in Basic, plus online ordering for takeout and delivery.",
      },
      {
        id: "premium",
        name: "Premium",
        summary: "Everything in Standard. Additional contents are still being finalized.",
      },
    ],
    groups: [
      {
        name: "Dine-in",
        rows: [
          { label: "Table map", values: [true, true, true] },
          { label: "Table QR ordering", values: [true, true, true] },
          { label: "POS order entry", values: [true, true, true] },
          { label: "Kitchen display", values: [true, true, true] },
          { label: "Floor service", values: [true, true, true] },
          { label: "Cash checkout and receipts", values: [true, true, true] },
        ],
      },
      {
        name: "Menu",
        rows: [
          { label: "Menu management and dish photos", values: [true, true, true] },
          { label: "Lunch, dinner and other menu times", values: [true, true, true] },
          { label: "Tax rate per item (dine-in and takeout)", values: [true, true, true] },
        ],
      },
      {
        name: "Online ordering",
        rows: [
          { label: "Your own online ordering page", values: [false, true, true] },
          { label: "Takeout with pickup times", values: [false, true, true] },
          { label: "Delivery (area, fee, minimum order)", values: [false, true, true] },
        ],
      },
      {
        name: "Administration",
        rows: [
          { label: "Staff roles and permissions", values: [true, true, true] },
          { label: "Japanese and English screens", values: [true, true, true] },
        ],
      },
    ],
    premiumExtra:
      "Premium's additional contents are still being finalized. We only describe what is confirmed.",
    notes: [
      "Every feature listed in the table is available today.",
      "In-store checkout currently supports cash. Cashless payments are not supported.",
      "Accounts are created by FORRES. Online sign-up and payment are not available yet.",
    ],
    futureTitle: "Not yet scheduled",
    future: [
      "Integration with external reservation and marketing services (under consideration)",
      "Online sign-up and payment",
    ],
  },

  start: {
    kicker: "Getting started",
    title: "Six steps from first contact to opening day.",
    lead: "FORRES creates your account, and setup follows what we learn about your restaurant.",
    steps: [
      {
        title: "Get in touch",
        body: "Send us your restaurant details and what you need using the form.",
      },
      {
        title: "Talk through your needs",
        body: "We ask about seats, opening hours and online ordering, and suggest a plan.",
      },
      { title: "Account created", body: "FORRES creates your restaurant's account." },
      {
        title: "Activate from your invitation",
        body: "The owner activates the account from the invitation they receive.",
      },
      {
        title: "Menu, tables and staff",
        body: "Set up dishes and photos, tables and QR codes, and staff accounts.",
      },
      {
        title: "Open for orders",
        body: "Place the QR codes on the tables and start taking orders.",
      },
    ],
  },

  faq: {
    kicker: "FAQ",
    title: "Frequently asked questions",
    items: [
      {
        q: "Do guests need to install an app?",
        a: "No. Scanning the table's QR code with a phone camera opens the menu in the browser. There is nothing to install and no sign-up.",
      },
      {
        q: "Can QR orders get mixed up between tables?",
        a: "Each table has its own QR code, and orders go onto that table's slip. Guests at the same table can keep ordering, and the bill is settled together.",
      },
      {
        q: "What can the POS do?",
        a: "Show table status on a map, enter orders from a photo menu, send them to the kitchen, take cash payments with change calculation, and show or print receipts.",
      },
      {
        q: "Can guests pay by credit card or e-money?",
        a: "In-store checkout currently supports cash. Cashless payments are not supported.",
      },
      {
        q: "Can I sign up myself and start right away?",
        a: "Accounts are currently created by FORRES. Online sign-up and payment are not available. Please contact us first.",
      },
      {
        q: "Can each staff member have their own account?",
        a: "Yes. Every staff member has an account, and their role (owner, manager, cashier, floor or kitchen) decides which screens they can use.",
      },
      {
        q: "How is it used in the kitchen?",
        a: "The kitchen screen runs in the browser on a tablet or display. Tickets are grouped by table, and tapping Done for a dish notifies floor staff on their phones.",
      },
      {
        q: "Which ways of ordering are supported?",
        a: "In the restaurant, staff can enter orders on the POS and guests can order with table QR codes. On the Standard plan and above, online orders for takeout and delivery are supported too.",
      },
      {
        q: "How much does it cost?",
        a: "Pricing is quoted for each restaurant's size and setup. Please ask using the contact form.",
      },
      {
        q: "Do I need special hardware?",
        a: "No dedicated app is needed; everything runs in the browser. We check the devices for the counter, kitchen and floor, and peripherals such as receipt printers, with you before you start.",
      },
    ],
  },

  finalCta: {
    title: "See your restaurant's flow on the real screens.",
    lead: "In a demo we walk through a table QR order reaching the kitchen, all the way to checkout.",
  },

  footer: {
    tagline: "POS, table QR ordering and kitchen display for restaurants",
    provider: "insyokuten is a restaurant service provided by FORRES.",
    productTitle: "Product",
    supportTitle: "Support",
    legalTitle: "Legal",
    faq: "FAQ",
    privacy: "Privacy policy",
    terms: "Terms of service",
    credits: "Photo credits",
    creditLine: "Dish photos in product screens: Wikimedia Commons (CC BY / CC0)",
  },

  featuresPage: {
    kicker: "Features",
    title: "Eight features for your restaurant's day.",
    lead: "Every image is a real screen. Table QR orders, kitchen, floor, checkout and online orders all share the same order data.",
    index: "All features",
  },

  pricingPage: {
    title: "Plans",
    lead: "The three plans differ in which features they include. Pricing is quoted for each restaurant's size and setup.",
    compareTitle: "Features by plan",
    questionsTitle: "Questions about pricing",
    faqIndexes: [8, 3, 4],
  },

  howPage: {
    title: "How it works",
    lead: "From first contact to opening day, and how a working day runs afterwards.",
    dayKicker: "A working day",
    dayTitle: "A day at your restaurant.",
    dayLead:
      "From the checks before opening to closing time, these are the screens used at each point.",
    day: [
      {
        time: "Before opening",
        title: "Check menus and ordering",
        points: [
          "Mark dishes that have run out as sold out",
          "Lunch and dinner menus switch at the times you set",
          "Check whether online ordering is open (Standard plan and above)",
        ],
      },
      {
        time: "During service",
        title: "Ordering, cooking, serving",
        points: [
          "Guests order with table QR codes; staff can also enter orders on the POS",
          "The kitchen cooks from tickets and taps Done for each dish",
          "Floor staff check ready dishes on their phones and tap Served",
        ],
      },
      {
        time: "When guests leave",
        title: "Checkout and clearing the table",
        points: [
          "Settle all of the table's orders together and check the change",
          "Show or print the receipt",
          "After checkout the table becomes free again",
        ],
      },
      {
        time: "Rush hour and closing",
        title: "Managing online orders",
        points: [
          "Pause new online orders",
          "Accept waiting orders, or decline them with a reason",
          "Record handover, delivery and payment",
        ],
      },
    ],
  },

  contactPage: {
    title: "Contact and demo requests",
    lead: "Ask about getting started, request a demo or ask about pricing. We will review your message and get back to you.",
    nextTitle: "What happens next",
    next: [
      "We review your message and get in touch.",
      "We learn how your restaurant works and schedule a demo.",
      "We suggest a plan and explain the steps to get started.",
    ],
    existingTitle: "Already using insyokuten?",
    existingBody: "Sign in to the staff screens here.",
    form: {
      legend: "Your inquiry",
      company: "Restaurant or company name",
      name: "Your name",
      email: "Email address",
      phone: "Phone number",
      stores: "Number of locations",
      storesOptions: ["1 location", "2–5 locations", "6 or more"],
      topics: "Interested in",
      topicsOptions: [
        "Demo",
        "Pricing",
        "Table QR ordering",
        "Online ordering and delivery",
        "Other",
      ],
      message: "Questions or requests",
      messageHint:
        "Telling us your number of seats, opening hours and current register helps us prepare.",
      required: "Required",
      optional: "Optional",
      consent: "I agree to the privacy policy",
      submit: "Send",
      sending: "Sending…",
      success: "Thank you. We have received your inquiry and will be in touch.",
      errorValidation: "Please check the highlighted fields.",
      errorRate: "Too many submissions in a short time. Please try again a little later.",
      errorGeneric: "Your message could not be sent. Please try again later.",
      notConfigured:
        "This form is not accepting submissions yet (no delivery destination is configured). Please contact your FORRES representative directly.",
      fieldErrors: {
        company: "Please enter your restaurant or company name.",
        name: "Please enter your name.",
        email: "Please enter a valid email address.",
        phone: "Use digits and hyphens only.",
        message: "Please keep it under 2,000 characters.",
        consent: "Please agree to the privacy policy.",
      },
    },
  },

  legal: {
    pendingTitle: "This page is in preparation",
    pendingBody:
      "The official text will be published after review and approval by FORRES. Until then, nothing on this page is in effect.",
    pendingSection: "To be published after approval.",
    privacySections: [
      "Operator",
      "Information we collect",
      "How we use it",
      "Sharing with third parties",
      "Security measures",
      "Access, correction and deletion requests",
      "Contact",
      "Changes",
    ],
    termsSections: [
      "Scope",
      "The service",
      "Accounts",
      "Fees and payment",
      "Prohibited conduct",
      "Changes and suspension",
      "Disclaimer",
      "Governing law and jurisdiction",
    ],
  },

  creditsPage: {
    title: "Photo credits",
    lead: "The product screens on this site show the real system with demo store data. The dish photos inside those screens are the following works.",
    columns: { dish: "Dish", author: "Author", license: "Licence", source: "Source" },
    note: "Photos were resized and cropped for display in the product.",
  },

  notFound: {
    title: "Page not found",
    body: "The page you are looking for may have moved or been removed.",
  },
};
