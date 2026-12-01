/**
 * POC step 1, scripted: a conversation that builds the shop's three modules (Authentication &
 * Users, Product management, Inventory) on an empty project through the agent's tools. The
 * "LLM" is the FakeProvider replaying these tool calls; everything else (commands, validation,
 * the engine) is real. Smaller than the hand-written shop in `examples/poc-business/shop`, but it
 * covers the POC behaviours: email uniqueness, pending → active through a simulated email,
 * suspended users, products that reference Auth, stock create / reserve / reject above stock /
 * release, and stock never negative.
 *
 * A second script extends the approved result with a new requirement (suspended sellers may keep
 * preparing products but cannot publish them) and shows explain-before-apply, impact and
 * regression.
 */
import type { FakeStep } from '../../src/index.js';

type Call = { name: string; arguments: unknown };
const tc = (name: string, args: unknown): Call => ({ name, arguments: args });
const calls = (...toolCalls: Call[]): FakeStep => ({ toolCalls });
const say = (content: string): FakeStep => ({ content });

export interface ScriptedTurn {
  readonly user: string;
  readonly replies: readonly FakeStep[];
}

const ana = { userId: 'u1', email: 'ana@example.com', name: 'Ana', role: 'seller', state: 'active' };
const ben = { userId: 'u2', email: 'ben@example.com', name: 'Ben', role: 'seller', state: 'suspended' };
const eve = { userId: 'u5', email: 'eve@example.com', name: 'Eve', role: 'seller', state: 'active' };
const mug = (state: string) => ({ productId: 'p1', sellerId: 'u1', title: 'Blue mug', price: '19.90', state });
const registration = {
  humanResponses: { registration: [{ email: 'Dana@Example.com ', name: 'Dana' }], verificationClick: [{ confirmed: true }] },
  externalResponses: { verificationEmail: [{ messageId: 'msg-0001', accepted: true }] },
};
const authorize = { actions: [], call: { process: 'process-authorize-seller', inputs: { userId: 'case.sellerId' }, outputs: { sellerAuthorized: 'result.authorized' } }, transaction: true };
const productInputs = { inputs: [{ name: 'productId', type: 'text' }, { name: 'sellerId', type: 'text' }], outputs: [] };

export const POC_TURNS: readonly ScriptedTurn[] = [
  {
    user: 'I want an executable model of a small online shop: users, products and inventory.',
    replies: [
      calls(
        tc('record_decision', { id: 'decision-email-verification', question: 'Must a new user verify their email before the account is active?', options: ['yes, by a link in an email', 'no'] }),
        tc('record_decision', { id: 'decision-overbooking', question: 'What happens when a reservation asks for more than the available stock?', options: ['reject it', 'accept it and backorder'] }),
        tc('ask_user', {
          question: 'Before I model this I need a few rules from you.',
          missing: ['Must users verify their email before they are active?', 'Which user roles exist, and who may sell?', 'Can a user be suspended, and what may a suspended user still do?', 'What happens when a reservation is larger than the available stock?'],
        }),
      ),
    ],
  },
  {
    user: 'Emails are unique. New users are pending until they open the link in a (simulated) verification email, then active. Roles: customer, seller, admin; sellers and admins may sell. An admin can suspend an active user; suspended users cannot manage products. Reservations above the available stock are rejected, and stock can never go negative. Start with users.',
    replies: [
      calls(
        tc('record_decision', { id: 'decision-email-verification', status: 'resolved', resolution: 'Yes: pending until the verification link is opened, then active.' }),
        tc('record_decision', { id: 'decision-overbooking', status: 'resolved', resolution: 'Rejected; stock never goes negative.' }),
        tc('upsert_module', { id: 'module-auth', name: 'Authentication & Users', description: 'Who may use the shop: registration, email verification, activation and suspension.' }),
      ),
      calls(
        tc('upsert_entity', {
          id: 'entity-user',
          module: 'module-auth',
          name: 'User',
          businessId: 'userId',
          fields: [
            { key: 'userId', name: 'User id', type: 'text', required: true, unique: true },
            { key: 'email', name: 'Email', type: 'text', required: true, unique: true },
            { key: 'name', name: 'Name', type: 'text' },
            { key: 'role', name: 'Role', type: 'enum', values: ['customer', 'seller', 'admin'], default: 'seller', required: true },
          ],
        }),
        tc('upsert_rule', { id: 'rule-email-format', module: 'module-auth', name: 'Email looks like an address', kind: 'validation', entity: 'entity-user', expression: 'contains(record.email, "@") and len(record.email) >= 3', explanation: 'An email address must contain "@".', checkOnSave: true }),
        tc('upsert_rule', { id: 'rule-email-verified', module: 'module-auth', name: 'Email verified', kind: 'condition', expression: 'case.confirmed == true', explanation: 'The user opened the verification link.', rationale: 'Owner: new users stay pending until they open the link in the verification email.' }),
        tc('upsert_rule', { id: 'rule-user-active', module: 'module-auth', name: 'User is active', kind: 'condition', expression: 'exists(lookup(@entity-user, case.userId)) and lookup(@entity-user, case.userId).state == "active"', explanation: 'The user exists and is active (not pending or suspended).' }),
        tc('upsert_rule', { id: 'rule-user-authorized', module: 'module-auth', name: 'User has a selling role', kind: 'condition', expression: 'lookup(@entity-user, case.userId).role in ["seller", "admin"]', explanation: 'Only sellers and admins may manage products.' }),
        tc('upsert_rule', { id: 'rule-user-can-sell', module: 'module-auth', name: 'User may sell', kind: 'validation', expression: '@rule-user-active and @rule-user-authorized', explanation: 'Only active users with the seller or admin role may manage products.', rationale: 'Owner: suspended users cannot manage products; sellers and admins may sell.' }),
      ),
      calls(
        tc('upsert_state_machine', {
          id: 'state-machine-user',
          module: 'module-auth',
          entity: 'entity-user',
          name: 'User lifecycle',
          initial: 'pending',
          states: ['pending', 'active', 'suspended'],
          transitions: [
            { id: 'activate', name: 'Activate', from: ['pending'], to: 'active', guard: 'rule-email-verified' },
            { id: 'suspend', name: 'Suspend', from: ['active'], to: 'suspended' },
            { id: 'reinstate', name: 'Reinstate', from: ['suspended'], to: 'active' },
          ],
        }),
        tc('create_process', {
          id: 'process-register',
          module: 'module-auth',
          name: 'Register user',
          outline: {
            name: 'Register user',
            steps: [
              { id: 'submit', type: 'userTask', name: 'Submit registration' },
              { id: 'createUser', name: 'Create pending user' },
              { id: 'sendVerification', type: 'serviceTask', name: 'Send verification email' },
              { id: 'confirm', type: 'userTask', name: 'Open verification link' },
              { id: 'verified', type: 'xor', name: 'Email verified?', branches: [{ label: 'Yes', to: 'activate' }, { label: 'No', end: true, default: true }] },
              { id: 'activate', name: 'Activate user', end: true },
            ],
          },
        }),
        tc('create_process', { id: 'process-authorize-seller', module: 'module-auth', name: 'Authorize seller', outline: { name: 'Authorize seller', steps: [{ id: 'loadUser', name: 'Load user' }, { id: 'checkSeller', type: 'businessRuleTask', name: 'Check user may sell', end: true }] } }),
        tc('create_process', { id: 'process-suspend-user', module: 'module-auth', name: 'Suspend user', outline: { name: 'Suspend user', steps: [{ id: 'suspend', name: 'Suspend user', end: true }] } }),
      ),
      calls(
        tc('bind_process', {
          process: 'process-register',
          contract: { inputs: [{ name: 'userId', type: 'text' }], outputs: [] },
          elements: {
            submit: { actions: [{ kind: 'humanInput', key: 'registration', prompt: 'Enter your email and name', fields: [{ name: 'email', type: 'text' }, { name: 'name', type: 'text', required: false }] }] },
            createUser: { actions: [{ kind: 'create', entity: 'entity-user', values: { userId: 'case.userId', email: 'lower(trim(case.email))', name: 'case.name' }, as: 'createdUser' }] },
            sendVerification: { actions: [{ kind: 'externalCall', key: 'verificationEmail', system: 'Email service', operation: 'send verification email', request: { to: 'lower(trim(case.email))', userId: 'case.userId' }, as: 'emailReceipt' }] },
            confirm: { actions: [{ kind: 'humanInput', key: 'verificationClick', prompt: 'Did the user open the link?', fields: [{ name: 'confirmed', type: 'boolean' }] }] },
            activate: { actions: [{ kind: 'transition', machine: 'state-machine-user', transition: 'activate', id: 'case.userId' }] },
          },
          flows: { Flow_verified_activate: { condition: 'rule-email-verified' } },
        }),
        tc('bind_process', {
          process: 'process-authorize-seller',
          contract: { inputs: [{ name: 'userId', type: 'text' }], outputs: [{ name: 'authorized', type: 'boolean' }] },
          elements: {
            loadUser: { actions: [{ kind: 'read', entity: 'entity-user', id: 'case.userId', as: 'user' }] },
            checkSeller: { actions: [{ kind: 'validate', rule: 'rule-user-can-sell' }, { kind: 'calculate', expression: 'true', as: 'authorized' }] },
          },
        }),
        tc('bind_process', {
          process: 'process-suspend-user',
          contract: { inputs: [{ name: 'userId', type: 'text' }], outputs: [] },
          elements: { suspend: { actions: [{ kind: 'transition', machine: 'state-machine-user', transition: 'suspend', id: 'case.userId' }] } },
        }),
      ),
      calls(
        tc('upsert_scenario', { id: 'scenario-register-verified', process: 'process-register', name: 'Register, verify and activate', inputs: { userId: 'u4' }, ...registration, expected: { outcome: 'completed', visited: ['activate'], store: { 'entity-user': { u4: { email: 'dana@example.com', state: 'active' } } } } }),
        tc('upsert_scenario', { id: 'scenario-register-duplicate-email', process: 'process-register', name: 'Duplicate email rejected', initialStore: { 'entity-user': [{ ...ana, email: 'dana@example.com' }] }, inputs: { userId: 'u4' }, ...registration, expected: { outcome: 'failed', failureCode: 'E-CONSTRAINT-UNIQUE', store: { 'entity-user': { u4: null } } } }),
        tc('upsert_scenario', { id: 'scenario-register-unverified', process: 'process-register', name: 'Register without verifying', inputs: { userId: 'u4' }, ...registration, humanResponses: { ...registration.humanResponses, verificationClick: [{ confirmed: false }] }, expected: { outcome: 'completed', store: { 'entity-user': { u4: { state: 'pending' } } } } }),
        tc('upsert_scenario', { id: 'scenario-register-bad-email', process: 'process-register', name: 'Malformed email rejected', inputs: { userId: 'u4' }, ...registration, humanResponses: { ...registration.humanResponses, registration: [{ email: 'dana', name: 'Dana' }] }, expected: { outcome: 'failed', failureCode: 'E-VALIDATION-FAILED', store: { 'entity-user': { u4: null } } } }),
        tc('upsert_scenario', { id: 'scenario-authorize-seller', process: 'process-authorize-seller', name: 'Active seller is authorized', initialStore: { 'entity-user': [ana] }, inputs: { userId: 'u1' }, expected: { outcome: 'completed', case: { authorized: true } } }),
        tc('upsert_scenario', { id: 'scenario-authorize-suspended', process: 'process-authorize-seller', name: 'Suspended seller is not authorized', initialStore: { 'entity-user': [ben] }, inputs: { userId: 'u2' }, expected: { outcome: 'failed', failureCode: 'E-VALIDATION-FAILED' } }),
        tc('upsert_scenario', { id: 'scenario-suspend-user', process: 'process-suspend-user', name: 'Suspend an active user', initialStore: { 'entity-user': [ana] }, inputs: { userId: 'u1' }, expected: { outcome: 'completed', store: { 'entity-user': { u1: { state: 'suspended' } } } } }),
        tc('upsert_scenario', { id: 'scenario-suspend-suspended-rejected', process: 'process-suspend-user', name: 'Suspending a suspended user is rejected', initialStore: { 'entity-user': [ben] }, inputs: { userId: 'u2' }, expected: { outcome: 'failed', failureCode: 'E-TRANSITION-INVALID', store: { 'entity-user': { u2: { state: 'suspended' } } } } }),
        tc('record_assumption', { id: 'assumption-user-id-given', module: 'module-auth', statement: 'The user id is given by the caller (e.g. the sign-up form), not generated by the model.', about: ['process-register'] }),
      ),
      say('Authentication & Users is modelled [module-auth]: the user entity [entity-user] with unique email, the lifecycle pending → active → suspended [state-machine-user], registration with a simulated verification email [process-register], Authorize seller [process-authorize-seller] and Suspend user [process-suspend-user], with 8 scenarios. One assumption is open: [assumption-user-id-given].'),
    ],
  },
  {
    user: 'Now products: an active seller creates a product draft (title and a price above 0), can update it, publish it and deactivate it. Only the seller who owns a product may change it.',
    replies: [
      calls(
        tc('upsert_module', { id: 'module-product', name: 'Product management', description: 'Sellers create, update, publish and deactivate products. Only active sellers may do so.', dependencies: ['module-auth'] }),
        tc('upsert_entity', {
          id: 'entity-product',
          module: 'module-product',
          name: 'Product',
          businessId: 'productId',
          fields: [
            { key: 'productId', name: 'Product id', type: 'text', required: true, unique: true },
            { key: 'sellerId', name: 'Seller', type: 'reference', required: true, reference: { entity: 'entity-user' } },
            { key: 'title', name: 'Title', type: 'text', required: true },
            { key: 'price', name: 'Price', type: 'decimal', required: true },
          ],
        }),
      ),
      calls(
        tc('upsert_rule', { id: 'rule-price-positive', module: 'module-product', name: 'Price is positive', kind: 'validation', entity: 'entity-product', expression: 'record.price > 0', explanation: 'A product price must be more than 0.', rationale: 'Owner: a price above 0.', checkOnSave: true }),
        tc('upsert_rule', { id: 'rule-product-owner', module: 'module-product', name: 'Seller owns the product', kind: 'validation', expression: 'exists(lookup(@entity-product, case.productId)) and lookup(@entity-product, case.productId).sellerId == case.sellerId', explanation: 'Only the seller who created a product may change it.', rationale: 'Owner: only the seller who owns a product may change it.' }),
        tc('upsert_rule', { id: 'rule-product-publishable', module: 'module-product', name: 'Product is complete', kind: 'condition', expression: 'len(trim(record.title)) > 0 and record.price > 0', explanation: 'A product needs a title and a price before it is published.' }),
        tc('upsert_state_machine', {
          id: 'state-machine-product',
          module: 'module-product',
          entity: 'entity-product',
          name: 'Product lifecycle',
          initial: 'draft',
          states: ['draft', 'published', 'deactivated'],
          terminal: ['deactivated'],
          transitions: [
            { id: 'publish', name: 'Publish', from: ['draft'], to: 'published', guard: 'rule-product-publishable' },
            { id: 'deactivate', name: 'Deactivate', from: ['draft', 'published'], to: 'deactivated' },
          ],
        }),
      ),
      calls(
        tc('create_process', { id: 'process-create-product', module: 'module-product', name: 'Create product', outline: { name: 'Create product', steps: [{ id: 'createDraft', name: 'Save product draft' }, { id: 'authorize', type: 'callActivity', name: 'Authorize seller', end: true }] }, calls: { authorize: 'process-authorize-seller' } }),
        tc('create_process', { id: 'process-update-product', module: 'module-product', name: 'Update product', outline: { name: 'Update product', steps: [{ id: 'authorize', type: 'callActivity', name: 'Authorize seller' }, { id: 'checkOwner', type: 'businessRuleTask', name: 'Check seller owns product' }, { id: 'update', name: 'Update product', end: true }] }, calls: { authorize: 'process-authorize-seller' } }),
        tc('create_process', { id: 'process-publish-product', module: 'module-product', name: 'Publish product', outline: { name: 'Publish product', steps: [{ id: 'authorize', type: 'callActivity', name: 'Authorize seller' }, { id: 'checkOwner', type: 'businessRuleTask', name: 'Check seller owns product' }, { id: 'publish', name: 'Publish product', end: true }] }, calls: { authorize: 'process-authorize-seller' } }),
        tc('create_process', { id: 'process-deactivate-product', module: 'module-product', name: 'Deactivate product', outline: { name: 'Deactivate product', steps: [{ id: 'authorize', type: 'callActivity', name: 'Authorize seller' }, { id: 'checkOwner', type: 'businessRuleTask', name: 'Check seller owns product' }, { id: 'deactivate', name: 'Deactivate product', end: true }] }, calls: { authorize: 'process-authorize-seller' } }),
      ),
      calls(
        tc('bind_process', {
          process: 'process-create-product',
          transaction: true,
          contract: { inputs: [{ name: 'productId', type: 'text' }, { name: 'sellerId', type: 'text' }, { name: 'title', type: 'text' }, { name: 'price', type: 'decimal' }], outputs: [] },
          elements: { createDraft: { actions: [{ kind: 'create', entity: 'entity-product', values: { productId: 'case.productId', sellerId: 'case.sellerId', title: 'case.title', price: 'case.price' } }] }, authorize },
        }),
        tc('bind_process', {
          process: 'process-update-product',
          contract: { inputs: [...productInputs.inputs, { name: 'title', type: 'text' }, { name: 'price', type: 'decimal' }], outputs: [] },
          elements: { authorize, checkOwner: { actions: [{ kind: 'validate', rule: 'rule-product-owner' }] }, update: { actions: [{ kind: 'update', entity: 'entity-product', id: 'case.productId', values: { title: 'case.title', price: 'case.price' } }] } },
        }),
        tc('bind_process', {
          process: 'process-publish-product',
          contract: productInputs,
          elements: { authorize, checkOwner: { actions: [{ kind: 'validate', rule: 'rule-product-owner' }] }, publish: { actions: [{ kind: 'transition', machine: 'state-machine-product', transition: 'publish', id: 'case.productId' }] } },
        }),
        tc('bind_process', {
          process: 'process-deactivate-product',
          contract: productInputs,
          elements: { authorize, checkOwner: { actions: [{ kind: 'validate', rule: 'rule-product-owner' }] }, deactivate: { actions: [{ kind: 'transition', machine: 'state-machine-product', transition: 'deactivate', id: 'case.productId' }] } },
        }),
      ),
      calls(
        tc('upsert_scenario', { id: 'scenario-create-product', process: 'process-create-product', name: 'Active seller creates a product', initialStore: { 'entity-user': [ana] }, inputs: { productId: 'p1', sellerId: 'u1', title: 'Blue mug', price: '19.90' }, expected: { outcome: 'completed', visited: ['createDraft', 'authorize', 'loadUser', 'checkSeller'], case: { sellerAuthorized: true }, store: { 'entity-product': { p1: { state: 'draft', price: '19.9', sellerId: 'u1' } } } } }),
        tc('upsert_scenario', { id: 'scenario-create-product-suspended', process: 'process-create-product', name: 'Suspended user cannot create a product', description: 'Authorize seller rejects the suspended user; the transaction rolls back the saved draft.', initialStore: { 'entity-user': [ben] }, inputs: { productId: 'p1', sellerId: 'u2', title: 'Red mug', price: '12.00' }, expected: { outcome: 'failed', failureCode: 'E-VALIDATION-FAILED', store: { 'entity-product': { p1: null } } } }),
        tc('upsert_scenario', { id: 'scenario-create-product-zero-price', process: 'process-create-product', name: 'A price of 0 is rejected', initialStore: { 'entity-user': [ana] }, inputs: { productId: 'p1', sellerId: 'u1', title: 'Free mug', price: '0' }, expected: { outcome: 'failed', failureCode: 'E-VALIDATION-FAILED', store: { 'entity-product': { p1: null } } } }),
        tc('upsert_scenario', { id: 'scenario-update-product', process: 'process-update-product', name: 'Seller updates own product', initialStore: { 'entity-user': [ana], 'entity-product': [mug('draft')] }, inputs: { productId: 'p1', sellerId: 'u1', title: 'Blue mug, large', price: '24.50' }, expected: { outcome: 'completed', store: { 'entity-product': { p1: { title: 'Blue mug, large', price: '24.5' } } } } }),
        tc('upsert_scenario', { id: 'scenario-update-product-not-owner', process: 'process-update-product', name: 'Another seller cannot update the product', initialStore: { 'entity-user': [ana, eve], 'entity-product': [mug('draft')] }, inputs: { productId: 'p1', sellerId: 'u5', title: 'Hijacked', price: '1.00' }, expected: { outcome: 'failed', failureCode: 'E-VALIDATION-FAILED', store: { 'entity-product': { p1: { title: 'Blue mug' } } } } }),
        tc('upsert_scenario', { id: 'scenario-publish-product', process: 'process-publish-product', name: 'Seller publishes a product', initialStore: { 'entity-user': [ana], 'entity-product': [mug('draft')] }, inputs: { productId: 'p1', sellerId: 'u1' }, expected: { outcome: 'completed', store: { 'entity-product': { p1: { state: 'published' } } } } }),
        tc('upsert_scenario', { id: 'scenario-publish-deactivated-rejected', process: 'process-publish-product', name: 'A deactivated product cannot be published', initialStore: { 'entity-user': [ana], 'entity-product': [mug('deactivated')] }, inputs: { productId: 'p1', sellerId: 'u1' }, expected: { outcome: 'failed', failureCode: 'E-TRANSITION-INVALID', store: { 'entity-product': { p1: { state: 'deactivated' } } } } }),
        tc('upsert_scenario', { id: 'scenario-deactivate-product', process: 'process-deactivate-product', name: 'Seller deactivates a product', initialStore: { 'entity-user': [ana], 'entity-product': [mug('published')] }, inputs: { productId: 'p1', sellerId: 'u1' }, expected: { outcome: 'completed', store: { 'entity-product': { p1: { state: 'deactivated' } } } } }),
        tc('upsert_scenario', { id: 'scenario-deactivate-product-not-owner', process: 'process-deactivate-product', name: 'Another seller cannot deactivate the product', initialStore: { 'entity-user': [ana, eve], 'entity-product': [mug('published')] }, inputs: { productId: 'p1', sellerId: 'u5' }, expected: { outcome: 'failed', failureCode: 'E-VALIDATION-FAILED', store: { 'entity-product': { p1: { state: 'published' } } } } }),
      ),
      say('Product management is modelled [module-product], depending on [module-auth]: every product process calls [process-authorize-seller], so a suspended seller is stopped ([scenario-create-product-suspended]).'),
    ],
  },
  {
    user: 'Last, inventory: stock is kept per published product. A reservation takes units from the available stock; above the available stock it is rejected. Releasing a reservation gives the units back. Stock never goes negative.',
    replies: [
      calls(
        tc('upsert_module', { id: 'module-inventory', name: 'Inventory', description: 'Stock per product: create stock, reserve and release it. Stock never goes negative.', dependencies: ['module-product'] }),
        tc('upsert_entity', {
          id: 'entity-stock',
          module: 'module-inventory',
          name: 'Stock',
          businessId: 'stockId',
          fields: [
            { key: 'stockId', name: 'Stock id', type: 'text', required: true, unique: true },
            { key: 'productId', name: 'Product', type: 'reference', required: true, unique: true, reference: { entity: 'entity-product' } },
            { key: 'available', name: 'Available', type: 'number', required: true, default: 0 },
            { key: 'reserved', name: 'Reserved', type: 'number', required: true, default: 0 },
          ],
        }),
      ),
      calls(
        tc('upsert_entity', {
          id: 'entity-reservation',
          module: 'module-inventory',
          name: 'Reservation',
          businessId: 'reservationId',
          fields: [
            { key: 'reservationId', name: 'Reservation id', type: 'text', required: true, unique: true },
            { key: 'stockId', name: 'Stock', type: 'reference', required: true, reference: { entity: 'entity-stock' } },
            { key: 'quantity', name: 'Quantity', type: 'number', required: true },
          ],
        }),
        tc('upsert_state_machine', { id: 'state-machine-reservation', module: 'module-inventory', entity: 'entity-reservation', name: 'Reservation lifecycle', initial: 'held', states: ['held', 'released'], terminal: ['released'], transitions: [{ id: 'release', name: 'Release', from: ['held'], to: 'released' }] }),
        tc('upsert_rule', { id: 'rule-product-published', module: 'module-inventory', name: 'Product is published', kind: 'validation', expression: 'exists(lookup(@entity-product, case.productId)) and lookup(@entity-product, case.productId).state == "published"', explanation: 'Stock is kept only for published products.', rationale: 'Owner: stock is kept per published product.' }),
        tc('upsert_rule', { id: 'rule-stock-count-valid', module: 'module-inventory', name: 'Initial stock is not negative', kind: 'validation', expression: 'case.available >= 0', explanation: 'New stock starts at 0 or more units.' }),
        tc('upsert_rule', { id: 'rule-quantity-positive', module: 'module-inventory', name: 'Quantity is positive', kind: 'validation', expression: 'case.quantity > 0', explanation: 'A reservation is for at least one unit.' }),
        tc('upsert_rule', { id: 'rule-stock-sufficient', module: 'module-inventory', name: 'Enough stock', kind: 'condition', expression: 'case.quantity <= lookup(@entity-stock, case.stockId).available', explanation: 'The quantity asked for is not more than what is available.', rationale: 'Owner: reservations above the available stock are rejected.' }),
        tc('upsert_rule', { id: 'rule-stock-never-negative', module: 'module-inventory', name: 'Stock never negative', kind: 'invariant', entity: 'entity-stock', expression: 'record.available >= 0 and record.reserved >= 0', explanation: 'Available and reserved stock are never below 0.', rationale: 'Owner requirement: inventory can never go negative.' }),
      ),
      calls(
        tc('create_process', { id: 'process-create-stock', module: 'module-inventory', name: 'Create stock', outline: { name: 'Create stock', steps: [{ id: 'checkProduct', type: 'businessRuleTask', name: 'Check product is published' }, { id: 'createStock', name: 'Create stock', end: true }] } }),
        tc('create_process', {
          id: 'process-reserve-stock',
          module: 'module-inventory',
          name: 'Reserve stock',
          outline: {
            name: 'Reserve stock',
            steps: [
              { id: 'checkQuantity', type: 'businessRuleTask', name: 'Check quantity' },
              { id: 'enough', type: 'xor', name: 'Enough stock?', branches: [{ label: 'Yes', to: 'reserve' }, { label: 'No', to: 'reject', default: true }] },
              { id: 'reserve', name: 'Reserve stock', end: true },
              { id: 'reject', name: 'Reject reservation', end: true },
            ],
          },
        }),
        tc('create_process', { id: 'process-release-stock', module: 'module-inventory', name: 'Release stock', outline: { name: 'Release stock', steps: [{ id: 'loadReservation', name: 'Load reservation' }, { id: 'release', name: 'Release reservation', end: true }] } }),
      ),
      calls(
        tc('bind_process', {
          process: 'process-create-stock',
          contract: { inputs: [{ name: 'stockId', type: 'text' }, { name: 'productId', type: 'text' }, { name: 'available', type: 'number' }], outputs: [] },
          elements: {
            checkProduct: { actions: [{ kind: 'validate', rule: 'rule-product-published' }, { kind: 'validate', rule: 'rule-stock-count-valid' }] },
            createStock: { actions: [{ kind: 'create', entity: 'entity-stock', values: { stockId: 'case.stockId', productId: 'case.productId', available: 'case.available' } }] },
          },
        }),
        tc('bind_process', {
          process: 'process-reserve-stock',
          transaction: true,
          contract: { inputs: [{ name: 'reservationId', type: 'text' }, { name: 'stockId', type: 'text' }, { name: 'quantity', type: 'number' }], outputs: [] },
          elements: {
            checkQuantity: { actions: [{ kind: 'validate', rule: 'rule-quantity-positive' }] },
            reserve: {
              actions: [
                { kind: 'create', entity: 'entity-reservation', values: { reservationId: 'case.reservationId', stockId: 'case.stockId', quantity: 'case.quantity' } },
                { kind: 'update', entity: 'entity-stock', id: 'case.stockId', values: { available: 'record.available - case.quantity', reserved: 'record.reserved + case.quantity' } },
              ],
            },
            reject: { actions: [{ kind: 'fail', code: 'E-INSUFFICIENT-STOCK', message: 'reservation rejected: the quantity asked for is more than the available stock' }] },
          },
          flows: { Flow_enough_reserve: { condition: 'rule-stock-sufficient' } },
        }),
        tc('bind_process', {
          process: 'process-release-stock',
          transaction: true,
          contract: { inputs: [{ name: 'reservationId', type: 'text' }], outputs: [] },
          elements: {
            loadReservation: { actions: [{ kind: 'read', entity: 'entity-reservation', id: 'case.reservationId', as: 'reservation' }] },
            release: {
              actions: [
                { kind: 'transition', machine: 'state-machine-reservation', transition: 'release', id: 'case.reservationId' },
                { kind: 'update', entity: 'entity-stock', id: 'case.reservation.stockId', values: { available: 'record.available + case.reservation.quantity', reserved: 'record.reserved - case.reservation.quantity' } },
              ],
            },
          },
        }),
      ),
      calls(
        tc('upsert_scenario', { id: 'scenario-create-stock', process: 'process-create-stock', name: 'Create stock for a published product', initialStore: { 'entity-user': [ana], 'entity-product': [mug('published')] }, inputs: { stockId: 's1', productId: 'p1', available: 3 }, expected: { outcome: 'completed', store: { 'entity-stock': { s1: { available: '3', reserved: '0' } } } } }),
        tc('upsert_scenario', { id: 'scenario-create-stock-unpublished', process: 'process-create-stock', name: 'No stock for a draft product', initialStore: { 'entity-user': [ana], 'entity-product': [mug('draft')] }, inputs: { stockId: 's1', productId: 'p1', available: 3 }, expected: { outcome: 'failed', failureCode: 'E-VALIDATION-FAILED', store: { 'entity-stock': { s1: null } } } }),
        tc('upsert_scenario', { id: 'scenario-reserve-stock', process: 'process-reserve-stock', name: 'Reserve within available stock', initialStore: { 'entity-user': [ana], 'entity-product': [mug('published')], 'entity-stock': [{ stockId: 's1', productId: 'p1', available: 3, reserved: 0 }] }, inputs: { reservationId: 'r1', stockId: 's1', quantity: 2 }, expected: { outcome: 'completed', store: { 'entity-stock': { s1: { available: '1', reserved: '2' } }, 'entity-reservation': { r1: { state: 'held', quantity: '2' } } } } }),
        tc('upsert_scenario', { id: 'scenario-reserve-above-stock', process: 'process-reserve-stock', name: 'Reservation above stock rejected', initialStore: { 'entity-user': [ana], 'entity-product': [mug('published')], 'entity-stock': [{ stockId: 's1', productId: 'p1', available: 3, reserved: 0 }] }, inputs: { reservationId: 'r1', stockId: 's1', quantity: 5 }, expected: { outcome: 'failed', failureCode: 'E-INSUFFICIENT-STOCK', visited: ['reject'], store: { 'entity-stock': { s1: { available: '3', reserved: '0' } }, 'entity-reservation': { r1: null } } } }),
        tc('upsert_scenario', { id: 'scenario-reserve-zero', process: 'process-reserve-stock', name: 'A reservation of 0 units is rejected', initialStore: { 'entity-user': [ana], 'entity-product': [mug('published')], 'entity-stock': [{ stockId: 's1', productId: 'p1', available: 3, reserved: 0 }] }, inputs: { reservationId: 'r1', stockId: 's1', quantity: 0 }, expected: { outcome: 'failed', failureCode: 'E-VALIDATION-FAILED', store: { 'entity-reservation': { r1: null } } } }),
        tc('upsert_scenario', { id: 'scenario-release-stock', process: 'process-release-stock', name: 'Release restores stock', initialStore: { 'entity-user': [ana], 'entity-product': [mug('published')], 'entity-stock': [{ stockId: 's1', productId: 'p1', available: 1, reserved: 2 }], 'entity-reservation': [{ reservationId: 'r1', stockId: 's1', quantity: 2, state: 'held' }] }, inputs: { reservationId: 'r1' }, expected: { outcome: 'completed', store: { 'entity-stock': { s1: { available: '3', reserved: '0' } }, 'entity-reservation': { r1: { state: 'released' } } } } }),
        tc('upsert_scenario', { id: 'scenario-release-twice-rejected', process: 'process-release-stock', name: 'A released reservation cannot be released again', initialStore: { 'entity-user': [ana], 'entity-product': [mug('published')], 'entity-stock': [{ stockId: 's1', productId: 'p1', available: 3, reserved: 0 }], 'entity-reservation': [{ reservationId: 'r1', stockId: 's1', quantity: 2, state: 'released' }] }, inputs: { reservationId: 'r1' }, expected: { outcome: 'failed', failureCode: 'E-TRANSITION-INVALID', store: { 'entity-stock': { s1: { available: '3', reserved: '0' } } } } }),
      ),
      say('Inventory is modelled [module-inventory]: [process-reserve-stock] rejects a reservation above the available stock ([scenario-reserve-above-stock]) and [rule-stock-never-negative] is checked after every step.'),
    ],
  },
  {
    user: 'Check the whole model: is anything missing?',
    replies: [
      calls(tc('validate', { explore: true }), tc('check_scenarios', {}), tc('find_gaps', {})),
      say('Validation found no errors and every scenario meets its expectation. Still open: the assumption [assumption-user-id-given], and no process reinstates a suspended user yet (transition reinstate of [state-machine-user]).'),
    ],
  },
];

/** The new requirement on the approved model (POC steps 8–10, done by the agent). */
export const EXTENSION_TURNS: readonly ScriptedTurn[] = [
  {
    user: 'New requirement: suspended users cannot publish products, but they may keep preparing them (create and update drafts).',
    replies: [
      // The agent first tries to change the approved version directly: refused (E-IMMUTABLE).
      calls(tc('upsert_rule', { id: 'rule-user-suspended', module: 'module-auth', name: 'User is suspended', kind: 'condition', expression: 'lookup(@entity-user, case.userId).state == "suspended"' })),
      calls(tc('create_draft', { title: 'Suspended users cannot publish' })),
      calls(
        tc('upsert_rule', { id: 'rule-user-suspended', module: 'module-auth', name: 'User is suspended', kind: 'condition', expression: 'exists(lookup(@entity-user, case.userId)) and lookup(@entity-user, case.userId).state == "suspended"', explanation: 'The user exists and is suspended.' }),
        tc('upsert_rule', { id: 'rule-user-can-sell', expression: '(@rule-user-active or @rule-user-suspended) and @rule-user-authorized', explanation: 'Active or suspended users with the seller or admin role may prepare products.', rationale: 'Owner (new requirement): suspended users may keep preparing products; publishing is checked separately.' }),
        tc('upsert_rule', { id: 'rule-seller-not-suspended', module: 'module-product', name: 'Seller is not suspended', kind: 'validation', expression: 'lookup(@entity-user, case.sellerId).state != "suspended"', explanation: 'A suspended seller cannot publish.', rationale: 'Owner (new requirement): suspended users cannot publish products.' }),
        tc('bind_process', { process: 'process-publish-product', elements: { checkOwner: { actions: [{ kind: 'validate', rule: 'rule-product-owner' }, { kind: 'validate', rule: 'rule-seller-not-suspended' }] } } }),
        tc('upsert_scenario', { id: 'scenario-publish-suspended-rejected', process: 'process-publish-product', name: 'Suspended seller cannot publish a product', initialStore: { 'entity-user': [{ ...ana, state: 'suspended' }], 'entity-product': [mug('draft')] }, inputs: { productId: 'p1', sellerId: 'u1' }, expected: { outcome: 'failed', failureCode: 'E-VALIDATION-FAILED', store: { 'entity-product': { p1: { state: 'draft' } } } } }),
      ),
      calls(tc('explain_changes', {})),
      calls(
        tc('ask_user', {
          question: 'This changes approved behaviour: a suspended seller can now create a product draft, so the approved scenarios "Suspended user cannot create a product" and "Suspended seller is not authorized" no longer hold. Is that intended?',
          options: ['yes, suspended sellers may prepare products', 'no, keep the approved behaviour'],
        }),
      ),
    ],
  },
  {
    user: 'Yes, that is intended.',
    replies: [
      calls(
        tc('upsert_scenario', { id: 'scenario-create-product-suspended', name: 'Suspended seller may prepare a product draft', description: 'New requirement: suspended sellers may keep preparing products.', expected: { outcome: 'completed', store: { 'entity-product': { p1: { state: 'draft' } } } } }),
        tc('upsert_scenario', { id: 'scenario-authorize-suspended', name: 'Suspended seller may prepare products', expected: { outcome: 'completed', case: { authorized: true } } }),
      ),
      calls(tc('explain_changes', {})),
      calls(tc('apply_changes', {})),
      say('Applied to the draft: [rule-seller-not-suspended] now stops suspended sellers at [process-publish-product]; [scenario-publish-suspended-rejected] proves it. Two approved expectations were edited on purpose; no other approved scenario changed.'),
    ],
  },
];
